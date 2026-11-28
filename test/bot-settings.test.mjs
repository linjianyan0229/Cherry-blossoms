import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, h, markRaw, nextTick } from 'vue'
import { botSettingsToDraft, parseBotSettingsDraft, readBotSettings } from '../frontend/utils/bot-settings.js'
import { emptyProviderSettings } from '../frontend/utils/provider-settings.js'

const empty = () => ({ trigger_commands: [], user_whitelist: [], group_whitelist: [] })
const componentUrl = new URL('../frontend/components/BotSettings.vue', import.meta.url)
const { descriptor, errors } = parse(await readFile(componentUrl, 'utf8'), { filename: 'BotSettings.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'bot-settings-regression', inlineTemplate: true })
const code = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => `${prefix}${quote}${specifier.endsWith('.vue') ? new URL('./helpers/app-select-fixture.mjs', import.meta.url).href : specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)}${quote}`)
const { default: BotSettings } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await nextTick() }

function setup(t) {
  const loads = []
  const saves = []
  const providerLoads = []
  const providerSaves = []
  const providerFetches = []
  const constructorKeys = ['Document', 'ShadowRoot']
  const originalConstructors = new Map(constructorKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.defineProperty(globalThis, 'Document', { configurable: true, value: class Document {} })
  Object.defineProperty(globalThis, 'ShadowRoot', { configurable: true, value: class ShadowRoot {} })
  const node = (type, text = '') => markRaw({ type, text, props: {}, children: [], options: type === 'select' ? [] : undefined, value: '', multiple: false, parent: null, getRootNode() { return {} }, addEventListener() {}, removeEventListener() {} })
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
  const app = renderer.createApp(BotSettings, {
    loadSettings: () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
    saveSettings: settings => new Promise((resolve, reject) => saves.push({ settings: structuredClone(settings), resolve, reject })),
    loadProviderSettings: () => new Promise((resolve, reject) => providerLoads.push({ resolve, reject })),
    saveProviderSettings: settings => new Promise((resolve, reject) => providerSaves.push({ settings: structuredClone(settings), resolve, reject })),
    fetchProviderModels: options => new Promise((resolve, reject) => providerFetches.push({ options: structuredClone(options), resolve, reject })),
  })
  app.component('AppSelect', { props: ['modelValue', 'options', 'disabled', 'ariaLabel', 'filterable', 'compact', 'placement'], emits: ['update:modelValue', 'change'], setup: (props, { emit }) => () => h('div', { role: 'combobox', value: props.modelValue, disabled: props.disabled, 'aria-label': props.ariaLabel, onChange: event => { emit('update:modelValue', event.target.value); emit('change', event.target.value); } }, props.options.map(option => h('span', option.label))) })
  const container = node('root')
  app.mount(container)
  let mounted = true
  const unmount = () => { if (mounted) { mounted = false; app.unmount() } }
  t.after(unmount)
  t.after(() => {
    for (const [key, descriptor] of originalConstructors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  return { container, loads, saves, providerLoads, providerSaves, providerFetches, unmount }
}
const all = (node, predicate) => [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]
const content = node => node.text + node.children.map(content).join('')
const byId = (fixture, id) => all(fixture.container, node => node.props.id === id)[0]
const form = fixture => all(fixture.container, node => node.type === 'form')[0]
const input = async (fixture, field, value) => { byId(fixture, `bot-settings-${field}`).props.onInput({ target: { value } }); await nextTick() }
const submit = fixture => form(fixture).props.onSubmit({ preventDefault() {} })

test('Settings drafts trim empty lines, deduplicate in order and preserve long identifiers as strings', () => {
  const parsed = parseBotSettingsDraft({ trigger_commands: ' /help \n\n/status\n/help', user_whitelist: ' 123\n123\n99999999999999999999 ', group_whitelist: '' })
  assert.equal(parsed.valid, true)
  assert.deepEqual(parsed.settings, { trigger_commands: ['/help', '/status'], user_whitelist: ['123', '99999999999999999999'], group_whitelist: [] })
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
  assert.match(content(fixture.container), /不会自动生成回复/)
  assert.match(content(fixture.container), /event_id/)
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
  assert.deepEqual(fixture.saves[0].settings, { trigger_commands: ['/help', '/status'], user_whitelist: ['123'], group_whitelist: [] })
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
  }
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

  assert.deepEqual(fixture.providerFetches[0].options, { provider: 'openai', base_url: 'https://api.openai.com/v1', api_key: 'temporary-fixture-key' })
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, true)
  assert.equal(byId(fixture, 'bot-settings-provider-reset').props.disabled, true)
  assert.equal(apiKey.props.disabled, true)
  assert.equal(byId(fixture, 'bot-settings-provider-openai-fetch').props.disabled, true)

  fixture.providerFetches[0].resolve({ models: [{
    id: 'provider-model-fixture', display_name: 'Provider Model', context_window: null,
    max_input_tokens: 1000000, thinking: true, vision: true,
  }], metadata_note: '供应商明确返回的能力。' })
  await flush()
  assert.match(content(fixture.container), /获取到 1 个模型/)
  assert.match(content(fixture.container), /1\.0M 最大输入/)
  assert.match(content(fixture.container), /可思考/)
  assert.match(content(fixture.container), /可识图/)
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, false)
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
