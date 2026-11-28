export const PROVIDER_IDS = ['openai', 'claude', 'compatible']

// Mirrors the source presets used by the API project's universal provider form.
export const CUSTOM_PROVIDER_SOURCES = [
  { id: 'newapi', title: 'NewAPI', description: '自部署 API 网关；请填写自己的服务地址。' },
  { id: 'custom_gateway', title: '自定义网关', description: '配置使用 OpenAI 兼容接口的网关。' },
  { id: 'custom', title: '其他兼容接口', description: '手动填写第三方 OpenAI 兼容服务。' },
]

export const CUSTOM_PROVIDER_SOURCE_IDS = CUSTOM_PROVIDER_SOURCES.map(source => source.id)
export const CUSTOM_PROVIDER_SOURCE_INFO = Object.fromEntries(CUSTOM_PROVIDER_SOURCES.map(source => [source.id, source]))

export const PROVIDER_INFO = {
  openai: { title: 'OpenAI', description: 'OpenAI 官方 API。', baseUrl: 'https://api.openai.com/v1' },
  claude: { title: 'Claude', description: 'Anthropic Claude 官方 API。', baseUrl: 'https://api.anthropic.com' },
  compatible: { title: '自定义供应商', description: '使用 OpenAI 兼容接口的第三方服务。', baseUrl: '' },
}

export function emptyProviderSettings() {
  return {
    active_provider: null,
    active_model: null,
    providers: PROVIDER_IDS.map(id => ({
      id,
      base_url: PROVIDER_INFO[id].baseUrl,
      ...(id === 'compatible' ? { source: 'custom', name: '' } : {}),
      api_key_configured: false,
      models: [],
    })),
  }
}

export function normalizeProviderModels(models) {
  if (!Array.isArray(models)) throw new Error('供应商返回了无效的模型列表。')
  const normalized = models.map(normalizeModel)
  if (new Set(normalized.map(model => model.id)).size !== normalized.length) throw new Error('模型列表中有重复项。')
  return normalized
}

function normalizeModel(model) {
  if (!model || typeof model !== 'object' || Array.isArray(model)
    || typeof model.id !== 'string' || !model.id.trim() || model.id.length > 200) {
    throw new Error('供应商返回了无效的模型列表。')
  }
  const contextWindow = model.context_window
  const maxInputTokens = model.max_input_tokens
  if (contextWindow !== null && contextWindow !== undefined
    && (!Number.isSafeInteger(contextWindow) || contextWindow < 1)) {
    throw new Error('供应商返回了无效的模型信息。')
  }
  if (maxInputTokens !== null && maxInputTokens !== undefined
    && (!Number.isSafeInteger(maxInputTokens) || maxInputTokens < 1)) {
    throw new Error('供应商返回了无效的模型信息。')
  }
  for (const key of ['thinking', 'vision']) {
    if (model[key] !== null && model[key] !== undefined && typeof model[key] !== 'boolean') {
      throw new Error('供应商返回了无效的模型信息。')
    }
  }
  return {
    id: model.id,
    display_name: typeof model.display_name === 'string' && model.display_name.trim() ? model.display_name : model.id,
    context_window: contextWindow ?? null,
    max_input_tokens: maxInputTokens ?? null,
    thinking: model.thinking ?? null,
    vision: model.vision ?? null,
    metadata_source: model.metadata_source === 'provider' ? 'provider' : 'unavailable',
  }
}

export function normalizeProviderSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('供应商设置格式无效。')
  }
  const rawProviders = Array.isArray(value.providers)
    ? value.providers
    : value.providers && typeof value.providers === 'object' && !Array.isArray(value.providers)
      ? PROVIDER_IDS.map(id => ({ ...value.providers[id], id }))
      : null
  if (!rawProviders || rawProviders.length !== PROVIDER_IDS.length) throw new Error('供应商设置格式无效。')
  if (value.active_provider !== null && !PROVIDER_IDS.includes(value.active_provider)) {
    throw new Error('当前供应商无效。')
  }
  if (value.active_model !== null && (typeof value.active_model !== 'string' || !value.active_model.trim())) {
    throw new Error('当前模型无效。')
  }
  const byId = new Map()
  for (const provider of rawProviders) {
    if (!provider || typeof provider !== 'object' || !PROVIDER_IDS.includes(provider.id) || byId.has(provider.id)
      || typeof provider.base_url !== 'string' || !Array.isArray(provider.models)
      || typeof provider.api_key_configured !== 'boolean' || Object.hasOwn(provider, 'api_key')) {
      throw new Error('供应商设置格式无效。')
    }
    const models = normalizeProviderModels(provider.models)
    const normalized = { id: provider.id, base_url: provider.base_url, api_key_configured: provider.api_key_configured, models }
    if (provider.id === 'compatible') {
      const source = provider.source ?? 'custom'
      const name = provider.name ?? ''
      if (!CUSTOM_PROVIDER_SOURCE_IDS.includes(source) || typeof name !== 'string'
        || Array.from(name.trim()).length > 80 || /[\u0000-\u001f\u007f]/u.test(name)) {
        throw new Error('自定义供应商信息无效。')
      }
      normalized.source = source
      normalized.name = name.trim()
    }
    byId.set(provider.id, normalized)
  }
  if (PROVIDER_IDS.some(id => !byId.has(id))) throw new Error('供应商设置不完整。')
  const providers = PROVIDER_IDS.map(id => byId.get(id))
  if (value.active_provider === null) {
    if (value.active_model !== null) throw new Error('未选择供应商时不能选择模型。')
  } else if (value.active_model !== null
    && !providers.find(provider => provider.id === value.active_provider).models.some(model => model.id === value.active_model)) {
    throw new Error('当前模型不在已获取的模型列表中。')
  }
  return { active_provider: value.active_provider, active_model: value.active_model, providers }
}

export function providerSettingsToDraft(settings) {
  const normalized = normalizeProviderSettings(settings)
  return {
    active_provider: normalized.active_provider || '',
    active_model: normalized.active_model || '',
    providers: Object.fromEntries(normalized.providers.map(provider => [provider.id, {
      base_url: provider.base_url,
      ...(provider.id === 'compatible' ? { source: provider.source, name: provider.name } : {}),
      api_key_configured: provider.api_key_configured,
      api_key: '',
      clear_api_key: false,
      models: provider.models,
    }])),
  }
}

export function providerSettingsPayload(draft) {
  const providers = PROVIDER_IDS.map(id => {
    const source = draft.providers[id]
    const provider = {
      id,
      base_url: source.base_url.trim(),
      models: source.models.map(normalizeModel),
    }
    if (id === 'compatible') {
      provider.source = source.source
      provider.name = source.name.trim()
    }
    if (source.api_key.trim()) provider.api_key = source.api_key.trim()
    else if (source.clear_api_key) provider.clear_api_key = true
    return provider
  })
  const activeProvider = draft.active_provider || null
  const activeModel = draft.active_model.trim() || null
  normalizeProviderSettings({ active_provider: activeProvider, active_model: activeModel,
    providers: providers.map(provider => ({
      id: provider.id,
      base_url: provider.base_url,
      ...(provider.id === 'compatible' ? { source: provider.source, name: provider.name } : {}),
      models: provider.models,
      api_key_configured: provider.clear_api_key ? false
        : draft.providers[provider.id].api_key_configured || Boolean(provider.api_key),
    })) })
  return {
    active_provider: activeProvider,
    active_model: activeModel,
    providers: Object.fromEntries(providers.map(provider => [provider.id, Object.fromEntries(
      Object.entries(provider).filter(([key]) => key !== 'id'),
    )])),
  }
}
