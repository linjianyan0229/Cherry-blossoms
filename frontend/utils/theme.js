export const THEME_STORAGE_KEY = 'onebot-console.theme'
export const THEME_PREFERENCES = ['system', 'light', 'dark']

export function normalizeThemePreference(value) {
  return THEME_PREFERENCES.includes(value) ? value : 'system'
}

export function resolveTheme(preference, systemDark = false) {
  const choice = normalizeThemePreference(preference)
  return choice === 'system' ? systemDark ? 'dark' : 'light' : choice
}

// One controller owns the document theme. Components subscribe to it instead of
// keeping independent preferences, including across login and teleported dialogs.
export function createThemeController(browserWindow) {
  let preference = 'system'
  let theme = 'light'
  let media
  let storage
  let started = false
  const listeners = new Set()
  const snapshot = () => ({ preference, theme })

  function apply() {
    theme = resolveTheme(preference, media?.matches === true)
    const document = browserWindow?.document
    const root = document?.documentElement
    if (root) {
      root.setAttribute('data-theme', theme)
      root.classList.toggle('dark', theme === 'dark')
      const color = browserWindow.getComputedStyle?.(root).getPropertyValue('--color-bg').trim()
      if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
    }
    for (const listener of listeners) listener(snapshot())
  }

  function systemChanged() {
    if (preference === 'system') apply()
  }

  function storageChanged(event) {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return
    if (storage && event.storageArea && event.storageArea !== storage) return
    preference = normalizeThemePreference(event.newValue)
    apply()
  }

  function start() {
    if (started) return snapshot()
    started = true
    try { storage = browserWindow?.localStorage } catch { /* Storage may be blocked. */ }
    try { preference = normalizeThemePreference(storage?.getItem(THEME_STORAGE_KEY)) } catch { preference = 'system' }
    try { media = browserWindow?.matchMedia?.('(prefers-color-scheme: dark)') } catch { /* Light is a safe fallback. */ }
    if (media?.addEventListener) media.addEventListener('change', systemChanged)
    else media?.addListener?.(systemChanged)
    browserWindow?.addEventListener?.('storage', storageChanged)
    apply()
    return snapshot()
  }

  function stop() {
    if (!started) return
    if (media?.removeEventListener) media.removeEventListener('change', systemChanged)
    else media?.removeListener?.(systemChanged)
    browserWindow?.removeEventListener?.('storage', storageChanged)
    started = false
  }

  function setPreference(value) {
    if (!THEME_PREFERENCES.includes(value)) return false
    preference = value
    try { storage?.setItem(THEME_STORAGE_KEY, value) } catch { /* Still apply the choice for this page. */ }
    apply()
    return true
  }

  return {
    get preference() { return preference },
    get theme() { return theme },
    start, stop, setPreference,
    subscribe(listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
  }
}
