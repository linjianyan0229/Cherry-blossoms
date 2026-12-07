import assert from 'node:assert/strict'
import test from 'node:test'
import { BOT_SETTINGS_TABS, WORKSPACE_VIEWS, parseWorkspaceHash, workspaceHash } from '../frontend/utils/navigation.js'

test('Legacy connection setup bookmarks open the connection tab in bot settings', () => {
  assert.deepEqual(parseWorkspaceHash('#setup'), { view: 'settings', settingsTab: 'connection', canonicalHash: '#settings/connection' })
  assert.equal(WORKSPACE_VIEWS.includes('setup'), false)
  assert.deepEqual(BOT_SETTINGS_TABS, ['basic', 'providers', 'connection'])
})

test('Settings hashes select and canonicalize every supported settings tab', () => {
  for (const [hash, settingsTab, canonicalHash] of [
    ['#settings', 'basic', '#settings'],
    ['#settings/basic', 'basic', '#settings'],
    ['#settings/providers', 'providers', '#settings/providers'],
    ['#settings/connection', 'connection', '#settings/connection'],
    ['#settings/', 'basic', '#settings'],
    ['#settings/unknown', 'basic', '#settings'],
  ]) {
    const expected = { view: 'settings', settingsTab, canonicalHash }
    assert.deepEqual(parseWorkspaceHash(hash), expected, hash)
    assert.deepEqual(parseWorkspaceHash(canonicalHash), expected, `${hash} must have a stable canonical route.`)
    assert.equal(workspaceHash('settings', settingsTab), canonicalHash)
  }
})

test('Workspace pages remain reachable while unknown or extra route segments fall back to overview', () => {
  for (const view of ['overview', 'logs', 'updates']) {
    assert.deepEqual(parseWorkspaceHash(`#${view}`), { view, settingsTab: 'basic', canonicalHash: `#${view}` })
    assert.equal(workspaceHash(view), `#${view}`)
  }
  for (const hash of [undefined, null, '', '#', '#events', '#unknown', '#setup/extra', '#logs/extra', '#settings/connection/extra']) {
    assert.deepEqual(parseWorkspaceHash(hash), { view: 'overview', settingsTab: 'basic', canonicalHash: '#overview' }, String(hash))
  }
  assert.equal(workspaceHash('unknown'), '#overview')
  assert.equal(workspaceHash('setup'), '#overview')
  assert.equal(workspaceHash('settings', 'unknown'), '#settings')
})
