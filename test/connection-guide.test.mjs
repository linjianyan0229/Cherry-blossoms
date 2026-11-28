import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, h, markRaw, nextTick } from 'vue'

const componentUrl = new URL('../frontend/components/ConnectionGuide.vue', import.meta.url)
const { descriptor, errors } = parse(await readFile(componentUrl, 'utf8'), { filename: 'ConnectionGuide.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'connection-guide-regression', inlineTemplate: true })
const code = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => `${prefix}${quote}${specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)}${quote}`)
const { default: ConnectionGuide } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await nextTick() }

function setup(t) {
  const originalFetch = globalThis.fetch
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalDocument = globalThis.Document
  const originalShadowRoot = globalThis.ShadowRoot
  globalThis.Document = class FixtureDocument {}
  globalThis.ShadowRoot = class FixtureShadowRoot {}
  const calls = []
  const copied = []
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }))
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async value => { copied.push(value) } } } })
  const node = (type, text = '') => markRaw({ type, text, value: '', props: {}, children: [], parent: null, addEventListener() {}, removeEventListener() {}, getRootNode: () => ({ activeElement: null }) })
  const remove = element => { const siblings = element.parent?.children || []; const index = siblings.indexOf(element); if (index >= 0) siblings.splice(index, 1); element.parent = null }
  const renderer = createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: text => node('#comment', text),
    setText: (element, text) => { element.text = text }, setComment: (element, text) => { element.text = text },
    setElementText: (element, text) => { element.text = text; element.children = [] },
    patchProp: (element, key, _previous, value) => { element.props[key] = value }, parentNode: element => element.parent,
    nextSibling: element => { const siblings = element.parent?.children || []; return siblings[siblings.indexOf(element) + 1] || null },
    insert(element, parent, anchor = null) { remove(element); element.parent = parent; const index = anchor ? parent.children.indexOf(anchor) : -1; if (index < 0) parent.children.push(element); else parent.children.splice(index, 0, element) }, remove,
  })
  const Dialog = { props: ['modelValue'], emits: ['update:modelValue'], setup: (props, { slots }) => () => props.modelValue ? h('aside', { class: 'dialog-fixture' }, [slots.default?.(), slots.footer?.()]) : null }
  const app = renderer.createApp(ConnectionGuide).component('el-dialog', Dialog)
  const container = node('root')
  app.mount(container)
  let mounted = true
  const unmount = () => { if (mounted) { mounted = false; app.unmount() } }
  t.after(() => {
    unmount()
    globalThis.fetch = originalFetch
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
    if (originalDocument) globalThis.Document = originalDocument
    else delete globalThis.Document
    if (originalShadowRoot) globalThis.ShadowRoot = originalShadowRoot
    else delete globalThis.ShadowRoot
  })
  return { calls, copied, container, unmount }
}
const all = (node, predicate) => [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]
const content = node => node.text + node.children.map(content).join('')
const element = (fixture, type, predicate = () => true) => all(fixture.container, node => node.type === type && predicate(node))[0]
const success = (call, data) => call.resolve({ ok: true, status: 200, json: async () => data })
function submit(fixture, host) {
  element(fixture, 'input', input => input.props.id === 'connection-host').props['onUpdate:modelValue'](host)
  element(fixture, 'form').props.onSubmit({ preventDefault() {}, stopPropagation() {} })
}
const endpoint = 'ws://172.23.0.1:3004/onebot/v11/ws'
const generated = { url: endpoint, token: 'fixture-secret-token', config: { network: { websocketClients: [{ name: 'onebot-desk', url: endpoint, token: 'fixture-secret-token' }] } } }

test('Connection tutorial mounts with only a credential-free metadata request and preserves a manual address', async t => {
  const fixture = setup(t)
  assert.match(content(fixture.container), /打开网络配置/)
  assert.match(content(fixture.container), /localhost \/ 127\.0\.0\.1/)
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].url, '/api/connection-config')
  assert.equal(fixture.calls[0].options.method, undefined)
  assert.equal(fixture.calls[0].options.credentials, 'same-origin')
  assert.equal(fixture.calls[0].options.cache, 'no-store')
  element(fixture, 'input').props['onUpdate:modelValue']('manual.example')
  success(fixture.calls[0], { url: endpoint, source: 'advertised_host', requires_host: false })
  await flush()
  assert.equal(element(fixture, 'input').value, 'manual.example')
  assert.equal(element(fixture, 'aside'), undefined)
  assert.doesNotMatch(content(fixture.container), /fixture-secret-token/)
})

test('Generate requests the token only on demand and closing clears all generated fields', async t => {
  const fixture = setup(t)
  success(fixture.calls[0], { url: endpoint, source: 'advertised_host', requires_host: false })
  await flush()
  submit(fixture, '172.23.0.1')
  assert.equal(fixture.calls.length, 2)
  assert.equal(fixture.calls[1].options.method, 'POST')
  assert.deepEqual(JSON.parse(fixture.calls[1].options.body), { host: endpoint })
  success(fixture.calls[1], generated)
  await flush()
  assert.ok(element(fixture, 'aside'))
  const token = element(fixture, 'input', input => input.props.id === 'generated-ws-token')
  assert.equal(token.props.type, 'password')
  assert.equal(token.props.value, generated.token)
  const copy = element(fixture, 'button', button => content(button) === '复制 Token')
  await copy.props.onClick()
  await flush()
  assert.deepEqual(fixture.copied, [generated.token])
  assert.match(content(fixture.container), /访问 Token已复制/)
  element(fixture, 'button', button => content(button) === '关闭并清除配置').props.onClick()
  await nextTick()
  assert.equal(element(fixture, 'aside'), undefined)
  assert.equal(element(fixture, 'input', input => input.props.id === 'generated-ws-token'), undefined)
  assert.doesNotMatch(content(fixture.container), /fixture-secret-token/)
})

test('Invalid endpoints do not request secrets and closing aborts an in-flight generation', async t => {
  const fixture = setup(t)
  success(fixture.calls[0], { url: '', source: 'manual', requires_host: true })
  await flush()
  submit(fixture, 'ws://user:password@example.com/ws?token=secret')
  await nextTick()
  assert.equal(fixture.calls.length, 1)
  assert.match(content(fixture.container), /请填写有效的 IP/)
  submit(fixture, endpoint)
  await nextTick()
  assert.equal(fixture.calls.length, 2)
  element(fixture, 'button', button => content(button) === '关闭并清除配置').props.onClick()
  assert.equal(fixture.calls[1].options.signal.aborted, true)
  success(fixture.calls[1], generated)
  await flush()
  assert.equal(element(fixture, 'aside'), undefined)
  assert.doesNotMatch(content(fixture.container), /fixture-secret-token/)
})

test('Unmount aborts metadata and generation requests and ignores late secret responses', async t => {
  const fixture = setup(t)
  submit(fixture, endpoint)
  await nextTick()
  assert.equal(fixture.calls.length, 2)
  fixture.unmount()
  assert.ok(fixture.calls.every(call => call.options.signal.aborted))
  success(fixture.calls[0], { url: endpoint })
  success(fixture.calls[1], generated)
  await flush()
  assert.equal(fixture.container.children.length, 0)
})
