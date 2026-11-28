import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { createRenderer, createSSRApp, h, markRaw, nextTick, reactive } from 'vue'
import { filterTerminalRows, scrollTerminalToBottom, terminalCopyText, terminalIsAtBottom, terminalRows, terminalText } from '../frontend/utils/terminal.js'

const componentUrl = new URL('../frontend/components/LogTerminal.vue', import.meta.url)
const source = await readFile(componentUrl, 'utf8')
const { descriptor, errors } = parse(source, { filename: 'LogTerminal.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'log-terminal-regression', inlineTemplate: true })
const code = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => {
  const url = specifier.endsWith('.vue') ? new URL('./helpers/app-select-fixture.mjs', import.meta.url).href : specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)
  return `${prefix}${quote}${url}${quote}`
})
const { default: LogTerminal } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)

function log(id, second, overrides = {}) {
  return { id, at: `2026-11-27T01:00:${String(second).padStart(2, '0')}Z`, level: 'info', category: 'event', message: `日志 ${id}`, details: {}, ...overrides }
}
const SelectFixture = { props: ['modelValue', 'options', 'disabled', 'ariaLabel', 'filterable', 'compact', 'placement'], emits: ['update:modelValue', 'change'], setup: (props, { emit }) => () => h('div', { role: 'combobox', value: props.modelValue, disabled: props.disabled, 'aria-label': props.ariaLabel, onChange: event => { emit('update:modelValue', event.target.value); emit('change', event.target.value); } }, props.options.map(option => h('span', option.label))) }
const render = (items = [], liveStatus = 'connected') => renderToString(createSSRApp(LogTerminal, { items, liveStatus }).component('AppSelect', SelectFixture))
const settle = async () => { await nextTick(); await nextTick() }

function mockRenderer() {
  const node = (type, text = '') => markRaw({ type, text, props: {}, children: [], parent: null, scrollTop: 0, scrollHeight: 0, clientHeight: 0 })
  const remove = element => {
    if (!element.parent) return
    const siblings = element.parent.children
    const index = siblings.indexOf(element)
    if (index !== -1) siblings.splice(index, 1)
    element.parent = null
  }
  const renderer = createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: text => node('#comment', text),
    setText: (element, text) => { element.text = text }, setComment: (element, text) => { element.text = text },
    setElementText(element, text) { element.text = text; element.children = [] },
    patchProp: (element, name, _old, value) => { element.props[name] = value },
    parentNode: element => element.parent,
    nextSibling(element) { const siblings = element.parent?.children || []; return siblings[siblings.indexOf(element) + 1] || null },
    insert(element, parent, anchor = null) {
      remove(element); element.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      if (index < 0) parent.children.push(element)
      else parent.children.splice(index, 0, element)
    },
    remove,
  })
  return { renderer, container: node('root') }
}
function findAll(node, predicate) {
  return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => findAll(child, predicate))]
}
function hasClass(node, value) { return String(node.props.class || '').split(/\s+/).includes(value) }
function findClass(node, value) { return findAll(node, element => hasClass(element, value))[0] }
function text(node) { return node.text + node.children.map(text).join('') }
function mounted(t, initial = {}) {
  const { renderer, container } = mockRenderer()
  const props = reactive({ items: [], liveStatus: 'connected', ...initial })
  const app = renderer.createApp({ setup: () => () => h(LogTerminal, props) }).component('AppSelect', SelectFixture)
  app.mount(container)
  let active = true
  const unmount = () => { if (active) { app.unmount(); active = false } }
  t.after(unmount)
  return { props, container, unmount, viewport: findClass(container, 'log-terminal-scroll') }
}

test('The real terminal shows oldest logs first with timestamps, level, category and original details', async () => {
  const items = [
    log('newest', 3, { level: 'error', category: 'api', details: { action: 'send_private_msg', payload: { message: '完整的原始内容' } } }),
    log('oldest', 1), log('middle', 2),
  ]
  const order = items.map(item => item.id)
  const html = await render(items)
  assert.ok(html.indexOf('日志 oldest') < html.indexOf('日志 middle'))
  assert.ok(html.indexOf('日志 middle') < html.indexOf('日志 newest'))
  assert.match(html, /datetime="2026-11-27T01:00:03\.000Z"/)
  assert.match(html, /ERROR · 错误/)
  assert.match(html, /接口/)
  assert.match(html, /send_private_msg/)
  assert.match(html, /完整的原始内容/)
  assert.match(html, /显示 3 \/ 3 条/)
  assert.deepEqual(items.map(item => item.id), order, 'Rendering must not reorder shared dashboard state.')
  assert.doesNotMatch(html, /<table\b|el-pagination|drawer|<textarea\b|contenteditable|type="submit"/)
})

test('Terminal rendering escapes HTML, keeps long multiline text and displays ANSI sequences as inert text', async () => {
  const message = '<script>globalThis.pwned=true</script>\n  第二行\n' + '长内容'.repeat(1800) + '\n\x1b[31mred\x1b[0m\n'
  const html = await render([log('unsafe', 1, {
    message, category: '<img src=x onerror=alert(1)>',
    details: { original: '<img src=x onerror=alert(1)>', lines: '一\n二', escape: '\x1b[2J' },
  })])
  assert.match(html, /&lt;script&gt;globalThis\.pwned=true&lt;\/script&gt;/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.ok(html.includes('\n  第二行\n' + '长内容'.repeat(1800) + '\n'))
  assert.ok(html.includes('\\u001b[31mred\\u001b[0m'))
  assert.ok(html.includes('&quot;lines&quot;: &quot;一\\n二&quot;'))
  assert.doesNotMatch(html, /<script\b|<img\b|<iframe\b|\x1b/)
  assert.equal(terminalText('A\x00\x9bB\t\n'), 'A\\u0000\\u009bB\t\n')
})

test('Keyword, level and category filters intersect and search complete details case-insensitively', () => {
  const rows = terminalRows([
    log('api-error', 4, { level: 'error', category: 'api', details: { account: 'USER-10001', deep: '可搜索详情' } }),
    log('event-error', 3, { level: 'error', category: 'event', message: 'USER-10001' }),
    log('api-info', 2, { level: 'info', category: 'api', message: 'USER-10001' }),
    log('different', 1, { level: 'error', category: 'api', details: { account: 'USER-20002' } }),
  ])
  assert.deepEqual(filterTerminalRows(rows, { query: ' user-10001 ', level: 'error', category: 'api' }).map(row => row.key), ['api-error'])
  assert.deepEqual(filterTerminalRows(rows, { query: '可搜索详情' }).map(row => row.key), ['api-error'])
  assert.equal(filterTerminalRows(rows, { query: 'does-not-exist' }).length, 0)
  assert.equal(filterTerminalRows(rows).length, 4)
})

test('Unknown timestamps, malformed rows and circular details stay readable without throwing', () => {
  const circular = { bigint: 123n }; circular.self = circular
  const rows = terminalRows([null, false, [], log('numeric', 3, { at: Date.parse('2026-11-27T01:00:03Z') / 1000 }), log('invalid', 1, { at: 'not-a-time', details: circular }), log('tie-new', 2), log('tie-old', 2)])
  assert.deepEqual(rows.map(row => row.key), ['invalid', 'tie-old', 'tie-new', 'numeric'])
  assert.equal(rows[0].time, '时间未知')
  assert.equal(rows[0].datetime, undefined)
  assert.match(rows[0].details, /循环引用/)
  assert.match(rows[0].details, /"bigint": "123"/)
  assert.deepEqual(terminalRows(null), [])
})

test('The terminal exposes an accessible read-only log, live/error status and clear empty states', async () => {
  const empty = await render([], 'disconnected')
  assert.match(empty, /等待运行日志/)
  assert.match(empty, /连接已断开，保留最近收到的日志/)
  assert.match(empty, /只读/)
  assert.match(empty, /role="log"/)
  assert.match(empty, /aria-live="polite"/)
  assert.match(empty, /tabindex="0"/)
  assert.match(empty, /class="log-terminal-copy" disabled/)
  const failed = await render([log('error', 1, { level: 'error', message: '原始错误消息' })], 'error')
  assert.match(failed, /连接异常/)
  assert.match(failed, /is-error/)
  assert.match(failed, /原始错误消息/)
  assert.match(await render([], 'connected'), /实时同步/)
})

test('The real terminal filter controls update matching rows, count, empty state and reset', async t => {
  const { container } = mounted(t, { items: [
    log('visible', 1, { level: 'error', category: 'api', details: { query: 'NEEDLE' } }),
    log('other-level', 2, { category: 'api', details: { query: 'NEEDLE' } }),
    log('other-category', 3, { level: 'error', details: { query: 'NEEDLE' } }),
  ] })
  findClass(container, 'log-terminal-search').props.onInput({ target: { value: 'needle' } })
  findClass(container, 'log-terminal-level').props.onChange({ target: { value: 'error' } })
  findClass(container, 'log-terminal-category').props.onChange({ target: { value: 'api' } })
  await settle()
  assert.deepEqual(findAll(container, node => hasClass(node, 'log-terminal-row')).map(node => node.props['data-log-id']), ['visible'])
  assert.equal(text(findClass(container, 'log-terminal-count')), '显示 1 / 3 条')
  findClass(container, 'log-terminal-search').props.onInput({ target: { value: 'missing' } })
  await settle()
  assert.match(text(findClass(container, 'log-terminal-empty')), /没有匹配的日志/)
  assert.equal(findClass(container, 'log-terminal-copy').props.disabled, true)
  findClass(container, 'log-terminal-reset').props.onClick()
  await settle()
  assert.equal(findAll(container, node => hasClass(node, 'log-terminal-row')).length, 3)
  assert.equal(findClass(container, 'log-terminal-search').props.value, '')
  assert.equal(findClass(container, 'log-terminal-level').props.value, 'all')
  assert.equal(findClass(container, 'log-terminal-category').props.value, 'all')
})

test('Terminal scrolling touches only its internal viewport and tolerates an absent element', () => {
  const writes = []
  const viewport = new Proxy({}, {
    get(_target, key) { assert.equal(key, 'scrollHeight'); return 9876 },
    set(_target, key, value) { writes.push([key, value]); return true },
  })
  scrollTerminalToBottom(viewport)
  scrollTerminalToBottom(null)
  assert.deepEqual(writes, [['scrollTop', 9876]])
  assert.equal(terminalIsAtBottom({ scrollHeight: 1000, clientHeight: 300, scrollTop: 680 }), true)
  assert.equal(terminalIsAtBottom({ scrollHeight: 1000, clientHeight: 300, scrollTop: 100 }), false)
  assert.equal(terminalIsAtBottom(null), true)
})

test('The real terminal follows bursts, pauses when scrolled upward and resumes only by explicit controls', async t => {
  const { props, container, viewport } = mounted(t, { items: [log('first', 1)] })
  container.scrollTop = 27
  viewport.clientHeight = 200
  viewport.scrollHeight = 600
  await settle()
  assert.equal(viewport.scrollTop, 600)
  props.items.unshift(...Array.from({ length: 70 }, (_, index) => log(`burst-${index}`, 4)))
  viewport.scrollHeight = 12000
  await settle()
  assert.equal(viewport.scrollTop, 12000)
  viewport.scrollTop = 100
  viewport.props.onScroll()
  await settle()
  assert.equal(findClass(container, 'log-terminal-follow').props.checked, false)
  assert.equal(viewport.props['aria-live'], 'off')
  props.items.unshift(log('while-paused', 5))
  viewport.scrollHeight = 12200
  await settle()
  assert.equal(viewport.scrollTop, 100, 'New logs must not move a reader inspecting older content.')
  assert.match(text(findClass(container, 'log-terminal-feedback')), /已暂停跟随/)
  findClass(container, 'log-terminal-bottom').props.onClick()
  await settle()
  assert.equal(viewport.scrollTop, 12200)
  assert.equal(findClass(container, 'log-terminal-follow').props.checked, true)
  findClass(container, 'log-terminal-follow').props.onChange({ target: { checked: false } })
  viewport.scrollTop = 200
  props.items.unshift(log('explicit-pause', 6))
  viewport.scrollHeight = 13000
  await settle()
  assert.equal(viewport.scrollTop, 200)
  findClass(container, 'log-terminal-follow').props.onChange({ target: { checked: true } })
  await settle()
  assert.equal(viewport.scrollTop, 13000)
  assert.equal(container.scrollTop, 27, 'Following may never scroll the page or ancestors.')
})

test('Viewport resize preserves following, respects pause and releases its observer on unmount', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const observers = []
  class Observer {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this) }
    observe(element) { this.element = element }
    disconnect() { this.disconnected = true }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: Observer })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous); else delete globalThis.ResizeObserver })
  const { container, viewport, unmount } = mounted(t, { items: [log('first', 1)] })
  viewport.scrollHeight = 500
  viewport.clientHeight = 200
  await settle()
  assert.equal(observers.length, 1)
  assert.equal(observers[0].element, viewport)
  viewport.scrollHeight = 800
  observers[0].callback()
  await settle()
  assert.equal(viewport.scrollTop, 800)
  findClass(container, 'log-terminal-follow').props.onChange({ target: { checked: false } })
  viewport.scrollTop = 20
  viewport.scrollHeight = 1000
  observers[0].callback()
  await settle()
  assert.equal(viewport.scrollTop, 20)
  unmount()
  assert.equal(observers[0].disconnected, true)
  observers[0].callback()
  await settle()
  assert.equal(viewport.scrollTop, 20, 'An already queued callback cannot scroll after disposal.')
})

test('Copy includes only visible logs in chronological order and retains complete raw details', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const copied = []
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { async writeText(value) { copied.push(value) } } } })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'navigator', previous); else delete globalThis.navigator })
  const items = [log('new', 3, { level: 'error', details: { message: '完整原文\n' + 'x'.repeat(10000) } }), log('hidden', 2), log('old', 1, { level: 'error' })]
  const { container } = mounted(t, { items })
  findClass(container, 'log-terminal-level').props.onChange({ target: { value: 'error' } })
  await settle()
  await findClass(container, 'log-terminal-copy').props.onClick()
  await settle()
  assert.equal(copied.length, 1)
  assert.ok(copied[0].indexOf('日志 old') < copied[0].indexOf('日志 new'))
  assert.doesNotMatch(copied[0], /日志 hidden/)
  assert.ok(copied[0].includes('x'.repeat(10000)))
  assert.ok(copied[0].includes('完整原文\\n'))
  assert.equal(copied[0], terminalCopyText(filterTerminalRows(terminalRows(items), { level: 'error' })))
  assert.match(text(findClass(container, 'log-terminal-feedback')), /可见日志已复制/)
})

test('Clipboard rejection displays manual-copy guidance and releases the copy button', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { async writeText() { throw new Error('Denied') } } } })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'navigator', previous); else delete globalThis.navigator })
  const { container } = mounted(t, { items: [log('first', 1)] })
  await findClass(container, 'log-terminal-copy').props.onClick()
  await settle()
  assert.match(text(findClass(container, 'log-terminal-feedback')), /复制失败，请选择日志内容后手动复制/)
  assert.equal(findClass(container, 'log-terminal-copy').props.disabled, false)
})
