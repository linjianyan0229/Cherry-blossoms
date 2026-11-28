import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { ElDropdown, ElDropdownItem, ElDropdownMenu, ID_INJECTION_KEY } from 'element-plus'
import { createRenderer, createSSRApp, h, inject, markRaw, nextTick, provide } from 'vue'
import { THEME_STORAGE_KEY } from '../frontend/utils/theme.js'

const componentUrl = new URL('../frontend/components/ThemeSwitcher.vue', import.meta.url)
const source = await readFile(componentUrl, 'utf8')
const { descriptor, errors } = parse(source, { filename: 'ThemeSwitcher.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'theme-switcher-regression', inlineTemplate: true })
const code = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => `${prefix}${quote}${specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)}${quote}`)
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
  const dropdowns = []
  const Dropdown = {
    props: ['trigger', 'placement', 'popperClass', 'showArrow', 'showTimeout', 'hideTimeout', 'persistent', 'hideOnClick'], emits: ['command', 'visible-change'],
    setup(props, { emit, slots }) {
      const entry = { props, emit }; dropdowns.push(entry)
      provide('theme-command', value => emit('command', value))
      return () => h('div', { class: 'dropdown-fixture' }, [slots.default?.(), slots.dropdown?.()])
    },
  }
  const Item = {
    props: ['command', 'textValue'],
    setup(props, { slots }) { const command = inject('theme-command'); return () => h('li', { role: 'menuitem', onClick: () => command(props.command) }, slots.default?.()) },
  }
  const app = renderer.createApp({ setup: () => () => h('main', Array.from({ length: count }, (_, key) => h(ThemeSwitcher, { key }))) })
    .component('el-dropdown', Dropdown)
    .component('el-dropdown-menu', { setup: (_props, { slots }) => () => h('ul', slots.default?.()) })
    .component('el-dropdown-item', Item)
  const container = node('root')
  app.mount(container)
  synchronize('system')
  t.after(() => app.unmount())
  return { container, dropdowns }
}
const all = (node, predicate) => [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]
const hasClass = (node, name) => String(node.props.class || '').split(/\s+/).includes(name)
const text = node => node.text + node.children.map(text).join('')
const option = (fixture, value) => all(fixture.container, node => node.props['data-theme-option'] === value)[0]
const selected = fixture => all(fixture.container, node => hasClass(node, 'theme-option') && hasClass(node, 'is-selected'))
const triggers = fixture => all(fixture.container, node => node.type === 'button' && hasClass(node, 'theme-switcher'))

test('The real Element Plus dropdown renders a native accessible theme trigger without a native select', async () => {
  const app = createSSRApp(ThemeSwitcher)
    .component('el-dropdown', ElDropdown).component('el-dropdown-menu', ElDropdownMenu).component('el-dropdown-item', ElDropdownItem)
  app.provide(ID_INJECTION_KEY, { prefix: 700, current: 0 })
  const html = await renderToString(app)
  assert.match(html, /<button[^>]*type="button"[^>]*class="theme-switcher/)
  assert.match(html, /aria-label="颜色主题，当前跟随系统（浅色）"/)
  assert.match(html, /aria-haspopup="menu"/)
  assert.match(html, /aria-expanded="false"/)
  assert.doesNotMatch(html, /<select\b|<option\b/)
})

test('The menu supplies three illustrated descriptions, a selected check and Element Plus dismissal behavior', async t => {
  const view = fixture(t)
  await settle()
  assert.deepEqual(all(view.container, node => hasClass(node, 'theme-option')).map(node => node.props['data-theme-option']), ['light', 'dark', 'system'])
  for (const value of ['light', 'dark', 'system']) assert.ok(all(option(view, value), node => hasClass(node, 'theme-option-icon')).length)
  assert.match(text(option(view, 'light')), /明亮清晰的日间外观/)
  assert.match(text(option(view, 'dark')), /柔和舒适的深色外观/)
  assert.match(text(option(view, 'system')), /随设备外观自动切换 · 当前浅色/)
  assert.equal(selected(view).length, 1)
  assert.equal(selected(view)[0].props['aria-current'], 'true')
  assert.equal(all(view.container, node => hasClass(node, 'theme-option-check')).length, 1)
  const dropdown = view.dropdowns[0]
  assert.equal(dropdown.props.trigger, 'click')
  assert.equal(dropdown.props.hideOnClick, true)
  assert.equal(dropdown.props.persistent, false)
  assert.equal(dropdown.props.placement, 'bottom-end')
  assert.equal(dropdown.props.popperClass, 'theme-menu-popper')
  dropdown.emit('visible-change', true)
  await settle()
  assert.equal(triggers(view)[0].props['aria-expanded'], true)
  assert.ok(hasClass(triggers(view)[0], 'is-open'))
  dropdown.emit('visible-change', false)
  await settle()
  assert.equal(triggers(view)[0].props['aria-expanded'], false)
})

test('Choosing a menu command updates both shared switchers and persists only the supported theme preference', async t => {
  const view = fixture(t, 2)
  await settle()
  for (const value of ['dark', 'light', 'system']) {
    option(view, value).props.onClick()
    await settle()
    assert.equal(values.get(THEME_STORAGE_KEY), value)
    assert.deepEqual(selected(view).map(node => node.props['data-theme-option']), [value, value])
    assert.equal(attributes.get('data-theme'), value === 'dark' ? 'dark' : 'light')
    assert.equal(classes.has('dark'), value === 'dark')
    for (const button of triggers(view)) assert.match(button.props['aria-label'], new RegExp(`当前${value === 'system' ? '跟随系统（浅色）' : value === 'dark' ? '深色' : '浅色'}`))
  }
  const count = writes.length
  view.dropdowns[0].emit('command', 'invalid-theme')
  await settle()
  assert.equal(writes.length, count)
  assert.deepEqual(selected(view).map(node => node.props['data-theme-option']), ['system', 'system'])
})

test('System and cross-tab updates refresh the check, icon and accessible label without extra writes', async t => {
  const view = fixture(t)
  await settle()
  const count = writes.length
  media.matches = true
  for (const listener of mediaListeners) listener({ matches: true })
  await settle()
  assert.match(triggers(view)[0].props['aria-label'], /当前跟随系统（深色）/)
  assert.match(text(option(view, 'system')), /当前深色/)
  synchronize('light')
  await settle()
  assert.equal(selected(view)[0].props['data-theme-option'], 'light')
  assert.match(triggers(view)[0].props['aria-label'], /当前浅色$/)
  assert.equal(writes.length, count)
  synchronize('system')
  media.matches = false
  for (const listener of mediaListeners) listener({ matches: false })
  await settle()
})
