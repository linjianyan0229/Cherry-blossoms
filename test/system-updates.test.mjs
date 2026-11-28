import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, markRaw, nextTick } from 'vue'

const source = await readFile(new URL('../frontend/components/SystemUpdates.vue', import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename: 'SystemUpdates.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'system-updates-test', inlineTemplate: true })
const vueImport = 'from ' + JSON.stringify(import.meta.resolve('vue'))
const code = compiled.content.replaceAll('from "vue"', vueImport).replaceAll("from 'vue'", vueImport)
const { default: SystemUpdates } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const snapshot = (connected = true) => ({ current_version: '0.0.1', latest: { version: '0.0.2', url: 'https://github.com/linjianyan0229/Cherry-blossoms/releases/tag/v0.0.2', notes: '<script>plain release notes</script>' }, checked_at: null, update_available: true, updater: { connected, phase: 'idle', busy: false, message: '', settings: { auto_update: false, interval_minutes: 60 } } })
const find = (root, predicate) => [...(predicate(root) ? [root] : []), ...root.children.flatMap(child => find(child, predicate))]
const text = node => node.text + node.children.map(text).join('')
const settle = async () => { await Promise.resolve(); await Promise.resolve(); await nextTick(); await nextTick() }
function fixture(t, overrides = {}) {
  const previous = globalThis.document
  globalThis.document = { activeElement: null }
  const node = (type, value = '') => markRaw({ type, tagName: type.toUpperCase(), text: value, children: [], props: {}, parent: null, addEventListener() {}, removeEventListener() {} })
  const remove = element => { const list = element.parent?.children || []; const i = list.indexOf(element); if (i >= 0) list.splice(i, 1); element.parent = null }
  const renderer = createRenderer({
    createElement: type => node(type), createText: value => node('#text', value), createComment: value => node('#comment', value),
    setText: (el, value) => { el.text = value }, setElementText: (el, value) => { el.text = value; el.children = [] },
    parentNode: el => el.parent, nextSibling: el => { const items = el.parent?.children || []; return items[items.indexOf(el) + 1] || null },
    patchProp: (el, key, _old, value) => { el.props[key] = value; if (key === 'value') el.value = value },
    insert(el, parent, anchor) { remove(el); el.parent = parent; const i = anchor ? parent.children.indexOf(anchor) : -1; if (i < 0) parent.children.push(el); else parent.children.splice(i, 0, el) }, remove,
  })
  const saves = [], updates = []
  const app = renderer.createApp(SystemUpdates, { loadVersion: async () => snapshot(), checkUpdates: async () => snapshot(), saveSettings: async settings => { saves.push(settings); return { ...snapshot(), updater: { ...snapshot().updater, settings } } }, startUpdate: async version => { updates.push(version); return { accepted: true } }, ...overrides })
  const container = node('root'); app.mount(container)
  let mounted = true
  const unmount = () => { if (mounted) { mounted = false; app.unmount() } }
  t.after(() => { unmount(); if (previous === undefined) delete globalThis.document; else globalThis.document = previous })
  return { container, saves, updates, unmount, byId: id => find(container, el => el.props.id === id)[0] }
}
test('System update view displays versions and renders release notes only as text', async t => {
  const f = fixture(t); await settle()
  assert.match(text(f.container), /v0.0.1/); assert.match(text(f.container), /v0.0.2/)
  assert.match(text(f.container), /<script>plain release notes/); assert.equal(find(f.container, el => el.type === 'script').length, 0)
  assert.equal(f.byId('start-system-update').props.disabled, false)
  assert.equal(f.updates.length, 0)
})
test('Docker update needs explicit confirmation and auto-update changes are saved separately', async t => {
  const f = fixture(t); await settle()
  f.byId('start-system-update').props.onClick(); await nextTick()
  assert.equal(f.updates.length, 0)
  await f.byId('confirm-system-update').props.onClick(); await settle()
  assert.deepEqual(f.updates, ['0.0.2'])
  f.byId('auto-update-enabled').props['onUpdate:modelValue'](true); await nextTick()
  const form = find(f.container, el => el.type === 'form')[0]
  await form.props.onSubmit({ preventDefault() {} }); await settle()
  assert.deepEqual(f.saves, [{ auto_update: true, interval_minutes: 60 }])
})
test('Unavailable updater disables installation and settings while version checks remain available', async t => {
  const f = fixture(t, { loadVersion: async () => snapshot(false) }); await settle()
  assert.equal(f.byId('start-system-update').props.disabled, true)
  assert.equal(f.byId('auto-update-enabled').props.disabled, true)
  assert.equal(f.byId('check-system-update').props.disabled, false)
})
test('Late version responses cannot update an unmounted view', async t => {
  let resolve
  const f = fixture(t, { loadVersion: () => new Promise(r => { resolve = r }) }); await settle()
  f.unmount(); resolve(snapshot()); await settle()
  assert.equal(find(f.container, el => el.props.id === 'start-system-update').length, 0)
})
