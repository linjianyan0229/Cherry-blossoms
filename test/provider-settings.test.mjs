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
  assert.deepEqual(models[0], { id: 'third-party-model', display_name: 'Third Party', context_window: null, max_input_tokens: null, max_output_tokens: null, thinking: null, vision: null, tool_call: null, audio_input: null, metadata_source: 'unavailable' })
  assert.deepEqual(normalizeProviderModels([{ id: 'reported-input-limit', max_input_tokens: 1000000 }])[0], {
    id: 'reported-input-limit', display_name: 'reported-input-limit', context_window: null, max_input_tokens: 1000000,
    max_output_tokens: null, thinking: null, vision: null, tool_call: null, audio_input: null, metadata_source: 'unavailable',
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

test('Output limits, tools and audio survive drafts while old models remain unknown', () => {
  const state = emptyProviderSettings()
  state.providers[0].models = [{ id: 'explicit', max_output_tokens: 8192, tool_call: false, audio_input: true }, { id: 'legacy' }]
  const saved = providerSettingsPayload(providerSettingsToDraft(normalizeProviderSettings(state))).providers.openai.models
  assert.equal(saved[0].max_output_tokens, 8192)
  assert.equal(saved[0].tool_call, false)
  assert.equal(saved[0].audio_input, true)
  assert.equal(saved[1].max_output_tokens, null)
  assert.equal(saved[1].tool_call, null)
  assert.equal(saved[1].audio_input, null)
  for (const patch of [{ max_output_tokens: 0 }, { max_output_tokens: 100000001 }, { tool_call: 'true' }, { audio_input: 1 }]) {
    assert.throws(() => normalizeProviderModels([{ id: 'invalid', ...patch }]), /无效的模型信息/)
  }
})

test('Reference capabilities survive draft and save without becoming provider confirmations', () => {
  const reference = { source: 'models.dev', provider_id: 'fixture', model_id: 'exact-model', match: 'model-id',
    context_window: 128000, max_input_tokens: 120000, max_output_tokens: 8192, thinking: true, vision: true, tool_call: true, audio_input: true }
  const state = emptyProviderSettings()
  state.providers[0].models = [{ id: 'exact-model', vision: false, reference: { ...reference, api_key: 'discard-this' } }]
  const normalized = normalizeProviderSettings(state)
  const draft = providerSettingsToDraft(normalized)
  const saved = providerSettingsPayload(draft).providers.openai.models[0]
  assert.deepEqual(saved.reference, reference)
  assert.equal(saved.vision, false)
  assert.equal(saved.thinking, null)
  assert.equal(saved.context_window, null)
  assert.equal(saved.metadata_source, 'unavailable')
  draft.providers.openai.models[0].reference.vision = false
  assert.equal(normalized.providers[0].models[0].reference.vision, true)
  for (const patch of [{ source: 'untrusted' }, { provider_id: 123 }, { model_id: 'other' }, { thinking: 'true' },
    { context_window: 0 }, { max_input_tokens: 100000001 }, { max_output_tokens: -1 },
    { tool_call: 'yes' }, { audio_input: [] }, { match: 'guessed' }]) {
    assert.throws(() => normalizeProviderModels([{ id: 'exact-model', reference: { ...reference, ...patch } }]), /参考信息无效/)
  }
})

const extendedSettings = () => ({ ...emptyProviderSettings(), providers: [...emptyProviderSettings().providers, {
  id: 'custom-cloud', name: '云账号', preset_id: 'reference-template', base_url: 'https://api.example.test/v1',
  protocol: 'gemini', auth_type: 'google-api-key', endpoint_is_full_url: false,
  models_url: 'https://api.example.test/v1/models', website_url: '', notes: '', region: '', api_version: '',
  protocol_detail: 'gemini', template_values: { ACCOUNT_ID: 'my-account' },
  api_key_configured: true, secrets_configured: { custom_headers: true },
  additional_secrets_configured: { GEMINI_API_KEY: true }, models: [],
}] })

test('Dynamic provider drafts retain configuration but send only new credentials and explicit removals', () => {
  const settings = extendedSettings()
  const draft = providerSettingsToDraft(settings)
  assert.equal(draft.providers['custom-cloud'].api_key, '')
  assert.deepEqual(draft.providers['custom-cloud'].additional_secrets, {})
  const unchanged = providerSettingsPayload(draft).providers['custom-cloud']
  assert.equal(unchanged.protocol, 'gemini')
  assert.equal(unchanged.endpoint_is_full_url, false)
  assert.deepEqual(unchanged.template_values, { ACCOUNT_ID: 'my-account' })
  for (const key of ['api_key', 'secrets', 'additional_secrets', 'secrets_configured', 'additional_secrets_configured']) assert.equal(Object.hasOwn(unchanged, key), false)
  draft.providers['custom-cloud'].additional_secrets.GEMINI_API_KEY = 'write-only-extra'
  draft.providers['custom-cloud'].secrets.custom_headers = '{"User-Agent":"local-agent"}'
  draft.providers['custom-cloud'].clear_secrets = ['aws_session_token']
  draft.providers['custom-cloud'].clear_api_key = true
  const changed = providerSettingsPayload(draft).providers['custom-cloud']
  assert.deepEqual(changed.additional_secrets, { GEMINI_API_KEY: 'write-only-extra' })
  assert.deepEqual(changed.secrets, { custom_headers: { 'User-Agent': 'local-agent' } })
  assert.deepEqual(changed.clear_secrets, ['aws_session_token'])
  assert.equal(changed.clear_api_key, true)
})

test('Malformed provider reads reject leaked credentials and invalid protocol or template state', () => {
  for (const [key, value] of Object.entries({ api_key: 'secret', secrets: {}, additional_secrets: {}, GEMINI_API_KEY: 'secret',
    protocol: 'unknown', auth_type: 'unknown', endpoint_is_full_url: 'yes',
    template_values: { GEMINI_API_KEY: 'secret' }, additional_secrets_configured: { GEMINI_API_KEY: 'secret' } })) {
    const settings = extendedSettings()
    settings.providers.at(-1)[key] = value
    assert.throws(() => normalizeProviderSettings(settings), undefined, key)
  }
})
