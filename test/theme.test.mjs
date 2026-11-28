import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createThemeController, normalizeThemePreference, resolveTheme, THEME_STORAGE_KEY } from '../frontend/utils/theme.js'

const bootstrap = await readFile(new URL('../frontend/public/theme-init.js', import.meta.url), 'utf8')

function fakeBrowser({ stored, dark = false, blocked = '', legacy = false, noMedia = false } = {}) {
  const attributes = new Map()
  const classes = new Set()
  const colors = []
  const windowListeners = new Map()
  const mediaListeners = new Set()
  const writes = []
  const values = new Map(stored === undefined ? [] : [[THEME_STORAGE_KEY, stored]])
  const storage = {
    getItem(key) { if (blocked === 'read') throw new Error('blocked'); return values.get(key) ?? null },
    setItem(key, value) { if (blocked === 'write') throw new Error('blocked'); writes.push([key, value]); values.set(key, value) },
  }
  const media = { matches: dark }
  if (legacy) {
    media.addListener = listener => mediaListeners.add(listener)
    media.removeListener = listener => mediaListeners.delete(listener)
  } else {
    media.addEventListener = (name, listener) => { assert.equal(name, 'change'); mediaListeners.add(listener) }
    media.removeEventListener = (name, listener) => { assert.equal(name, 'change'); mediaListeners.delete(listener) }
  }
  const root = {
    setAttribute(name, value) { attributes.set(name, value) },
    classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name) } },
  }
  const document = {
    documentElement: root,
    querySelector(selector) {
      assert.equal(selector, 'meta[name="theme-color"]')
      return { setAttribute(name, value) { assert.equal(name, 'content'); colors.push(value) } }
    },
  }
  const browser = {
    document,
    get localStorage() { if (blocked === 'access') throw new Error('blocked'); return storage },
    getComputedStyle(element) {
      assert.equal(element, root)
      return { getPropertyValue(name) { assert.equal(name, '--color-bg'); return attributes.get('data-theme') === 'dark' ? ' #161823 ' : ' #f5f6fa ' } }
    },
    addEventListener(name, listener) {
      const handlers = windowListeners.get(name) || new Set()
      handlers.add(listener); windowListeners.set(name, handlers)
    },
    removeEventListener(name, listener) { windowListeners.get(name)?.delete(listener) },
  }
  if (!noMedia) browser.matchMedia = query => { assert.equal(query, '(prefers-color-scheme: dark)'); return media }
  return {
    browser, storage, writes, attributes, classes, colors, values, mediaListeners, windowListeners,
    system(value) { media.matches = value; for (const listener of mediaListeners) listener({ matches: value }) },
    storageEvent(value, key = THEME_STORAGE_KEY, area = storage) {
      for (const listener of windowListeners.get('storage') || []) listener({ key, newValue: value, storageArea: area })
    },
  }
}

test('theme preference accepts only the three supported modes', () => {
  for (const choice of ['light', 'dark', 'system']) assert.equal(normalizeThemePreference(choice), choice)
  for (const choice of [null, undefined, '', 'DARK', 'auto', {}, 0]) assert.equal(normalizeThemePreference(choice), 'system')
  assert.equal(resolveTheme('system', true), 'dark')
  assert.equal(resolveTheme('system', false), 'light')
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(resolveTheme('dark', false), 'dark')
  assert.equal(resolveTheme('invalid', true), 'dark')
})

test('initial theme restores explicit preferences and defaults to the current system', () => {
  for (const [stored, dark, expected] of [[undefined, false, 'light'], [undefined, true, 'dark'], ['invalid', true, 'dark'], ['light', true, 'light'], ['dark', false, 'dark']]) {
    const fake = fakeBrowser({ stored, dark })
    const theme = createThemeController(fake.browser)
    assert.deepEqual(theme.start(), { preference: normalizeThemePreference(stored), theme: expected })
    assert.equal(fake.attributes.get('data-theme'), expected)
    assert.equal(fake.classes.has('dark'), expected === 'dark')
    assert.equal(fake.colors.at(-1), expected === 'dark' ? '#161823' : '#f5f6fa')
    assert.equal(fake.writes.length, 0)
  }
})

test('manual selection persists, ignores system changes, and resumes live system following', () => {
  const fake = fakeBrowser()
  const theme = createThemeController(fake.browser)
  const updates = []
  theme.start()
  const unsubscribe = theme.subscribe(value => updates.push(value))
  assert.equal(theme.setPreference('dark'), true)
  assert.equal(fake.values.get(THEME_STORAGE_KEY), 'dark')
  assert.deepEqual(updates.at(-1), { preference: 'dark', theme: 'dark' })
  const count = updates.length
  fake.system(true); fake.system(false)
  assert.equal(updates.length, count)
  assert.equal(theme.theme, 'dark')
  theme.setPreference('system')
  assert.equal(theme.theme, 'light')
  fake.system(true)
  assert.equal(theme.theme, 'dark')
  assert.equal(theme.preference, 'system')
  const accepted = updates.length
  assert.equal(theme.setPreference('unsupported'), false)
  assert.equal(updates.length, accepted)
  assert.equal(fake.writes.length, 2)
  unsubscribe()
  theme.setPreference('light')
  assert.equal(updates.length, accepted)
})

test('storage events synchronize other tabs and clear without echoing writes', () => {
  const fake = fakeBrowser({ dark: true })
  const theme = createThemeController(fake.browser)
  theme.start()
  fake.storageEvent('light')
  assert.equal(theme.preference, 'light')
  assert.equal(theme.theme, 'light')
  fake.storageEvent('dark', 'unrelated')
  fake.storageEvent('dark', THEME_STORAGE_KEY, {})
  assert.equal(theme.theme, 'light')
  fake.storageEvent(null, null)
  assert.equal(theme.preference, 'system')
  assert.equal(theme.theme, 'dark')
  fake.storageEvent('invalid')
  assert.equal(theme.preference, 'system')
  fake.storageEvent('light', THEME_STORAGE_KEY, undefined)
  assert.equal(theme.theme, 'light')
  assert.equal(fake.writes.length, 0)
})

test('blocked browser storage never prevents theme changes', () => {
  for (const blocked of ['access', 'read', 'write']) {
    const fake = fakeBrowser({ blocked, dark: true })
    const theme = createThemeController(fake.browser)
    assert.doesNotThrow(() => theme.start())
    assert.equal(theme.theme, 'dark')
    assert.doesNotThrow(() => theme.setPreference('light'))
    assert.equal(theme.theme, 'light')
    assert.equal(fake.attributes.get('data-theme'), 'light')
  }
})

test('listener lifecycle is idempotent for modern and legacy media queries', () => {
  for (const legacy of [false, true]) {
    const fake = fakeBrowser({ legacy })
    const theme = createThemeController(fake.browser)
    theme.start(); theme.start()
    assert.equal(fake.mediaListeners.size, 1)
    assert.equal(fake.windowListeners.get('storage').size, 1)
    theme.stop(); theme.stop()
    assert.equal(fake.mediaListeners.size, 0)
    assert.equal(fake.windowListeners.get('storage').size, 0)
    fake.system(true)
    assert.equal(theme.theme, 'light')
    fake.values.set(THEME_STORAGE_KEY, 'dark')
    theme.start()
    assert.equal(theme.theme, 'dark')
    assert.equal(fake.mediaListeners.size, 1)
    assert.equal(fake.windowListeners.get('storage').size, 1)
  }
})

test('theme can start with missing browser APIs or an unavailable media query', () => {
  for (const browser of [undefined, {}, fakeBrowser({ noMedia: true }).browser]) {
    const theme = createThemeController(browser)
    assert.deepEqual(theme.start(), { preference: 'system', theme: 'light' })
    assert.doesNotThrow(() => theme.setPreference('dark'))
    assert.equal(theme.theme, 'dark')
    theme.stop()
  }
  const fake = fakeBrowser()
  fake.browser.matchMedia = () => { throw new Error('unavailable') }
  assert.equal(createThemeController(fake.browser).start().theme, 'light')
})

test('first-paint bootstrap matches the live controller for every preference', () => {
  for (const stored of [undefined, 'system', 'light', 'dark', 'invalid']) {
    for (const dark of [false, true]) {
      const fake = fakeBrowser({ stored, dark })
      vm.runInNewContext(bootstrap, { window: fake.browser, document: fake.browser.document, localStorage: fake.storage })
      const initial = fake.attributes.get('data-theme')
      const theme = createThemeController(fake.browser)
      assert.equal(theme.start().theme, initial)
      assert.equal(fake.classes.has('dark'), initial === 'dark')
    }
  }
})

test('first-paint bootstrap tolerates denied storage and unsupported media queries', () => {
  const fake = fakeBrowser({ noMedia: true })
  const context = { window: fake.browser, document: fake.browser.document }
  Object.defineProperty(context, 'localStorage', { get() { throw new Error('blocked') } })
  assert.doesNotThrow(() => vm.runInNewContext(bootstrap, context))
  assert.equal(fake.attributes.get('data-theme'), 'light')
})

test('theme restores from a blocking head script before the app module loads', async () => {
  const html = await readFile(new URL('../frontend/index.html', import.meta.url), 'utf8')
  const init = html.indexOf('<script src="/theme-init.js"></script>')
  assert.ok(init > html.indexOf('<head>') && init < html.indexOf('</head>'))
  assert.ok(init < html.indexOf('type="module"'))
  const main = await readFile(new URL('../frontend/main.js', import.meta.url), 'utf8')
  assert.ok(main.indexOf('"./themes.css"') < main.indexOf('"./styles.css"'))
  assert.ok(main.indexOf('initializeTheme();') < main.indexOf('createApp({'))
})
