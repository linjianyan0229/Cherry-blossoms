export const WORKSPACE_VIEWS = Object.freeze(['overview', 'logs', 'settings', 'updates'])
export const BOT_SETTINGS_TABS = Object.freeze(['basic', 'providers', 'connection'])

export function parseWorkspaceHash(hash) {
  const route = String(hash || '').replace(/^#/, '')
  if (route === 'setup') return { view: 'settings', settingsTab: 'connection', canonicalHash: '#settings/connection' }

  const [view, tab, ...extra] = route.split('/')
  if (view === 'settings' && extra.length === 0) {
    const settingsTab = BOT_SETTINGS_TABS.includes(tab) ? tab : 'basic'
    return { view: 'settings', settingsTab, canonicalHash: workspaceHash('settings', settingsTab) }
  }
  if (WORKSPACE_VIEWS.includes(view) && view !== 'settings' && !tab && extra.length === 0) {
    return { view, settingsTab: 'basic', canonicalHash: workspaceHash(view) }
  }
  return { view: 'overview', settingsTab: 'basic', canonicalHash: '#overview' }
}

export function workspaceHash(view, settingsTab = 'basic') {
  if (view === 'settings') {
    const tab = BOT_SETTINGS_TABS.includes(settingsTab) ? settingsTab : 'basic'
    return tab === 'basic' ? '#settings' : '#settings/' + tab
  }
  return '#' + (WORKSPACE_VIEWS.includes(view) ? view : 'overview')
}
