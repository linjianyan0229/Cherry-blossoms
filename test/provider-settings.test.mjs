import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CUSTOM_PROVIDER_SOURCE_IDS,
  emptyProviderSettings,
  normalizeProviderModels,
  normalizeProviderSettings,
  providerSettingsPayload,
  providerSettingsToDraft,
} from '../frontend/utils/provider-settings.js'

test('Provider settings keep all three slots and never expose API keys in read state', () => {
  const settings = emptyProviderSettings()
  const draft = providerSettingsToDraft(settings)
  assert.deepEqual(Object.keys(draft.providers), ['openai', 'claude', 'compatible'])
  assert.equal(draft.providers.openai.api_key, '')
  assert.equal(draft.providers.openai.base_url, 'https://api.openai.com/v1')
  assert.equal(draft.providers.claude.base_url, 'https://api.anthropic.com')
  assert.equal(draft.providers.compatible.source, 'custom')
  assert.equal(draft.providers.compatible.name, '')
})

test('Custom provider source and display name survive normalization and save payload conversion', () => {
  const draft = providerSettingsToDraft(emptyProviderSettings())
  draft.providers.compatible.source = 'newapi'
  draft.providers.compatible.name = '  我的网关  '
  const payload = providerSettingsPayload(draft)
  assert.deepEqual(CUSTOM_PROVIDER_SOURCE_IDS, ['newapi', 'custom_gateway', 'custom'])
  assert.equal(payload.providers.compatible.source, 'newapi')
  assert.equal(payload.providers.compatible.name, '我的网关')
  assert.throws(() => normalizeProviderSettings({
    ...emptyProviderSettings(),
    providers: emptyProviderSettings().providers.map(provider => provider.id === 'compatible'
      ? { ...provider, source: 'untrusted-source' } : provider),
  }), /自定义供应商信息无效/)
  assert.throws(() => normalizeProviderSettings({
    ...emptyProviderSettings(),
    providers: emptyProviderSettings().providers.map(provider => provider.id === 'compatible'
      ? { ...provider, name: '网关'.repeat(41) } : provider),
  }), /自定义供应商信息无效/)
})

test('Provider payload sends a newly entered key but keeps an existing key write-only', () => {
  const draft = providerSettingsToDraft(emptyProviderSettings())
  draft.providers.openai.api_key = 'secret'
  draft.providers.openai.models = [{ id: 'gpt-4o', display_name: 'GPT-4o', context_window: null, thinking: null, vision: true, metadata_source: 'unavailable' }]
  const payload = providerSettingsPayload(draft)
  assert.equal(payload.providers.openai.api_key, 'secret')
  assert.equal(Object.hasOwn(payload.providers.claude, 'api_key'), false)
  assert.equal(Object.hasOwn(emptyProviderSettings().providers[0], 'api_key'), false)
})

test('Provider model metadata keeps unknown capabilities nullable and rejects malformed values', () => {
  const models = normalizeProviderModels([{ id: 'third-party-model', display_name: 'Third Party', context_window: null, thinking: null, vision: null }])
  assert.deepEqual(models[0], { id: 'third-party-model', display_name: 'Third Party', context_window: null, max_input_tokens: null, thinking: null, vision: null, metadata_source: 'unavailable' })
  assert.deepEqual(normalizeProviderModels([{ id: 'reported-input-limit', max_input_tokens: 1000000 }])[0], {
    id: 'reported-input-limit', display_name: 'reported-input-limit', context_window: null, max_input_tokens: 1000000,
    thinking: null, vision: null, metadata_source: 'unavailable',
  })
  assert.throws(() => normalizeProviderModels([{ id: 'bad', context_window: -1 }]), /无效的模型信息/)
  assert.throws(() => normalizeProviderModels([{ id: 'bad', vision: 'yes' }]), /无效的模型信息/)
})

test('Active model must belong to the selected provider', () => {
  const settings = emptyProviderSettings()
  settings.active_provider = 'openai'
  settings.active_model = 'missing'
  assert.throws(() => normalizeProviderSettings(settings), /当前模型不在已获取的模型列表中/)
})
