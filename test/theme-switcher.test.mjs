import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { ID_INJECTION_KEY } from 'element-plus'
import { createRenderer, createSSRApp, h, markRaw, nextTick } from 'vue'
import { THEME_STORAGE_KEY } from '../frontend/utils/theme.js'
import Shared, { captures as selects, resetCaptures } from './helpers/app-select-fixture.mjs'

const componentUrl = new URL('../frontend/components/ThemeSwitcher.vue', import.meta.url)
const source = await readFile(componentUrl, 'utf8')
const { descriptor, errors } = parse(source, { filename: 'ThemeSwitcher.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'theme-switcher-regression', inlineTemplate: true })
const code = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => `${prefix}${quote}${specifier === './AppSelect.vue' ? new URL('./helpers/app-select-fixture.mjs', import.meta.url).href : specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)}${quote}`)
const { default: ThemeSwitcher } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)

const values = new Map()
const listeners = new Map()
const mediaListeners = new Set()
const attributes = new Map()
const classes = new Set()
const writes = []
const media = { matches: false, addEventListener: (_name, fn) => mediaListeners.add(fn), removeEventListener: (_name, fn) => mediaListeners.delete(fn) }
const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); writes.push([key, value]) } }
const previousWindow = globalThis.window
globalThis.window = {
  localStorage: storage,
  matchMedia: () => media,
  document: {
    documentElement: { setAttribute: (key, value) => attributes.set(key, value), classList: { toggle: (key, enabled) => enabled ? classes.add(key) : classes.delete(key) } },
    querySelector: () => null,
  },
  addEventListener(name, fn) { const handlers = listeners.get(name) || new Set(); handlers.add(fn); listeners.set(name, handlers) },
  removeEventListener: (name, fn) => listeners.get(name)?.delete(fn),
}
test.after(() => { if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow })
const synchronize = value => { for (const listener of listeners.get('storage') || []) listener({ key: THEME_STORAGE_KEY, newValue: value, storageArea: storage }) }
const settle = async () => { await nextTick(); await nextTick() }

function fixture(t, count = 1) {
  const node = (type, text = '') => markRaw({ type, text, props: {}, parent: null, children: [] })
  const remove = element => { const siblings = element.parent?.children || []; const index = siblings.indexOf(element); if (index >= 0) siblings.splice(index, 1); element.parent = null }
  const renderer = createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: text => node('#comment', text),
    setText: (element, text) => { element.text = text }, setComment: (element, text) => { element.text = text },
    setElementText: (element, text) => { element.text = text; element.children = [] },
    patchProp: (element, key, _old, value) => { element.props[key] = value }, parentNode: element => element.parent,
    nextSibling: element => { const siblings = element.parent?.children || []; return siblings[siblings.indexOf(element) + 1] || null },
    insert(element, parent, anchor = null) { remove(element); element.parent = parent; const index = anchor ? parent.children.indexOf(anchor) : -1; if (index < 0) parent.children.push(element); else parent.children.splice(index, 0, element) }, remove,
  })
  resetCaptures()
  const app = renderer.createApp({ setup: () => () => h('main', Array.from({ length: count }, (_, key) => h(ThemeSwitcher, { key }))) }).component('AppSelect', Shared)
  const container = node('root')
  app.mount(container)
  synchronize('system')
  t.after(() => app.unmount())
  return { container, selects }
}
test('The theme uses the real shared accessible combobox and compact appearance', async () => {
  const app = createSSRApp(ThemeSwitcher).component('AppSelect', Shared)
  app.provide(ID_INJECTION_KEY, { prefix: 700, current: 0 })
  const html = await renderToString(app)
  assert.match(html, /role="combobox"/)
  assert.match(html, /app-select--compact/)
  assert.match(html, /aria-label="颜色主题，当前跟随系统（浅色）"/)
  assert.doesNotMatch(html, /<select\b|<option\b/)
})

test('Theme options keep descriptions and illustrations using the shared choice contract', async t => {
  const view = fixture(t)
  await settle()
  const props = view.selects[0].props
  assert.deepEqual(props.options.map(option => option.value), ['light', 'dark', 'system'])
  assert.ok(props.options.every(option => option.icon && option.description))
  assert.match(props.options[2].description, /当前浅色/)
  assert.equal(props.modelValue, 'system')
  assert.ok(props.compact)
  assert.equal(props.placement, 'bottom-end')
})

test('Choosing a shared option updates both selectors and persists only supported preferences', async t => {
  const view = fixture(t, 2)
  await settle()
  for (const value of ['dark', 'light', 'system']) {
    view.selects[0].choose(value)
    await settle()
    assert.equal(values.get(THEME_STORAGE_KEY), value)
    assert.deepEqual(view.selects.map(select => select.props.modelValue), [value, value])
    assert.equal(attributes.get('data-theme'), value === 'dark' ? 'dark' : 'light')
    assert.equal(classes.has('dark'), value === 'dark')
  }
  const count = writes.length
  view.selects[0].choose('invalid-theme')
  await settle()
  assert.equal(writes.length, count)
  assert.deepEqual(view.selects.map(select => select.props.modelValue), ['system', 'system'])
})

test('System and cross-tab changes update shared labels and selection without extra writes', async t => {
  const view = fixture(t)
  await settle()
  const count = writes.length
  media.matches = true
  for (const listener of mediaListeners) listener({ matches: true })
  await settle()
  assert.match(view.selects[0].props.ariaLabel, /当前跟随系统（深色）/)
  assert.match(view.selects[0].props.options[2].description, /当前深色/)
  synchronize('light')
  await settle()
  assert.equal(view.selects[0].props.modelValue, 'light')
  assert.match(view.selects[0].props.ariaLabel, /当前浅色$/)
  assert.equal(writes.length, count)
  synchronize('system')
  media.matches = false
  for (const listener of mediaListeners) listener({ matches: false })
  await settle()
})
