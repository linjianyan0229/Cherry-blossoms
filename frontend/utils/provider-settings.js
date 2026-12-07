export const PROVIDER_IDS = ['openai', 'claude', 'compatible']
export const PROVIDER_PROTOCOLS = [
  { value: 'openai', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic Messages' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'ollama', label: 'Ollama 原生接口' },
  { value: 'azure', label: 'Azure OpenAI' },
  { value: 'bedrock', label: 'AWS Bedrock' },
  { value: 'account', label: '客户端账号登录' },
]
export const PROVIDER_AUTH_TYPES = [
  { value: 'bearer', label: 'Bearer API Key' },
  { value: 'x-api-key', label: 'Anthropic x-api-key' },
  { value: 'google-api-key', label: 'Google API Key' },
  { value: 'api-key', label: 'Azure api-key' },
  { value: 'none', label: '无需认证' },
  { value: 'aws-sigv4', label: 'AWS Access Key / Secret Key' },
  { value: 'oauth', label: '客户端 OAuth 登录' },
]
export const PROVIDER_SECRET_FIELDS = ['aws_access_key_id', 'aws_secret_access_key', 'aws_session_token', 'custom_headers']
export const PROVIDER_ADDITIONAL_SECRET_FIELDS = ['apiKey', 'GEMINI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'accessKeyId', 'secretAccessKey', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_API_KEY']
export const PROVIDER_CONFIG_FIELDS = ['preset_id', 'name', 'protocol', 'auth_type', 'models_url', 'website_url', 'notes', 'region', 'api_version', 'protocol_detail']
const instanceId = /^[a-z][a-z0-9_-]{0,79}$/

export const providerProtocol = (id, config = {}) => config.protocol || (id === 'claude' ? 'anthropic' : 'openai')
export const providerAuthType = (id, config = {}) => config.auth_type || (id === 'claude' ? 'x-api-key' : 'bearer')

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

function normalizeModelReference(value, modelId) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.source !== 'models.dev'
    || typeof value.provider_id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.provider_id)
    || value.model_id !== modelId || !['endpoint', 'model-id'].includes(value.match)) {
    throw new Error('模型参考信息无效。')
  }
  const result = { source: 'models.dev', provider_id: value.provider_id, model_id: modelId, match: value.match }
  for (const key of ['context_window', 'max_input_tokens', 'max_output_tokens', 'thinking', 'vision', 'tool_call', 'audio_input']) {
    const field = value[key] ?? null
    if (field !== null && (['thinking', 'vision', 'tool_call', 'audio_input'].includes(key) ? typeof field !== 'boolean'
      : !Number.isSafeInteger(field) || field < 1 || field > 100_000_000)) throw new Error('模型参考信息无效。')
    result[key] = field
  }
  return result
}

function normalizeModel(model) {
  if (!model || typeof model !== 'object' || Array.isArray(model)
    || typeof model.id !== 'string' || !model.id.trim() || model.id.length > 256) {
    throw new Error('供应商返回了无效的模型列表。')
  }
  const contextWindow = model.context_window
  const maxInputTokens = model.max_input_tokens
  const maxOutputTokens = model.max_output_tokens
  if (contextWindow !== null && contextWindow !== undefined
    && (!Number.isSafeInteger(contextWindow) || contextWindow < 1)) {
    throw new Error('供应商返回了无效的模型信息。')
  }
  if (maxInputTokens !== null && maxInputTokens !== undefined
    && (!Number.isSafeInteger(maxInputTokens) || maxInputTokens < 1)) {
    throw new Error('供应商返回了无效的模型信息。')
  }
  if (maxOutputTokens !== null && maxOutputTokens !== undefined
    && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 100_000_000)) {
    throw new Error('供应商返回了无效的模型信息。')
  }
  for (const key of ['thinking', 'vision', 'tool_call', 'audio_input']) {
    if (model[key] !== null && model[key] !== undefined && typeof model[key] !== 'boolean') {
      throw new Error('供应商返回了无效的模型信息。')
    }
  }
  return {
    id: model.id,
    display_name: typeof model.display_name === 'string' && model.display_name.trim() ? model.display_name : model.id,
    context_window: contextWindow ?? null,
    max_input_tokens: maxInputTokens ?? null,
    max_output_tokens: maxOutputTokens ?? null,
    thinking: model.thinking ?? null,
    vision: model.vision ?? null,
    tool_call: model.tool_call ?? null,
    audio_input: model.audio_input ?? null,
    metadata_source: model.metadata_source === 'provider' ? 'provider' : 'unavailable',
    ...(model.reference == null ? {} : { reference: normalizeModelReference(model.reference, model.id) }),
  }
}

export function normalizeProviderSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('供应商设置格式无效。')
  }
  const rawProviders = Array.isArray(value.providers)
    ? value.providers
    : value.providers && typeof value.providers === 'object' && !Array.isArray(value.providers)
      ? Object.entries(value.providers).map(([id, config]) => ({ ...config, id }))
      : null
  if (!rawProviders || rawProviders.length < 3 || rawProviders.length > 128) throw new Error('供应商设置格式无效。')
  if (value.active_provider !== null && !rawProviders.some(provider => provider.id === value.active_provider)) {
    throw new Error('当前供应商无效。')
  }
  if (value.active_model !== null && (typeof value.active_model !== 'string' || !value.active_model.trim())) {
    throw new Error('当前模型无效。')
  }
  const byId = new Map()
  for (const provider of rawProviders) {
    if (!provider || typeof provider !== 'object' || !instanceId.test(provider.id) || byId.has(provider.id)
      || typeof provider.base_url !== 'string' || !Array.isArray(provider.models)
      || typeof provider.api_key_configured !== 'boolean'
      || ['api_key', 'secrets', 'additional_secrets', ...PROVIDER_SECRET_FIELDS, ...PROVIDER_ADDITIONAL_SECRET_FIELDS].some(key => Object.hasOwn(provider, key))) {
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
    for (const key of PROVIDER_CONFIG_FIELDS) {
      if (provider[key] !== undefined) {
        if (typeof provider[key] !== 'string') throw new Error('供应商配置字段无效。')
        normalized[key] = provider[key]
      }
    }
    if (!PROVIDER_PROTOCOLS.some(option => option.value === providerProtocol(provider.id, normalized))
      || !PROVIDER_AUTH_TYPES.some(option => option.value === providerAuthType(provider.id, normalized))) throw new Error('供应商协议或认证方式无效。')
    if (provider.secrets_configured !== undefined) {
      if (!provider.secrets_configured || typeof provider.secrets_configured !== 'object' || Array.isArray(provider.secrets_configured)
        || Object.entries(provider.secrets_configured).some(([key, configured]) => !PROVIDER_SECRET_FIELDS.includes(key) || typeof configured !== 'boolean')) throw new Error('供应商凭据状态无效。')
      normalized.secrets_configured = { ...provider.secrets_configured }
    }
    if (provider.endpoint_is_full_url !== undefined) {
      if (typeof provider.endpoint_is_full_url !== 'boolean') throw new Error('供应商地址模式无效。')
      normalized.endpoint_is_full_url = provider.endpoint_is_full_url
    }
    if (provider.template_values !== undefined) {
      if (!provider.template_values || typeof provider.template_values !== 'object' || Array.isArray(provider.template_values)
        || Object.entries(provider.template_values).some(([key, text]) => PROVIDER_ADDITIONAL_SECRET_FIELDS.includes(key) || typeof text !== 'string')) throw new Error('供应商模板参数无效。')
      normalized.template_values = { ...provider.template_values }
    }
    if (provider.additional_secrets_configured !== undefined) {
      if (!provider.additional_secrets_configured || typeof provider.additional_secrets_configured !== 'object' || Array.isArray(provider.additional_secrets_configured)
        || Object.entries(provider.additional_secrets_configured).some(([key, configured]) => !PROVIDER_ADDITIONAL_SECRET_FIELDS.includes(key) || typeof configured !== 'boolean')) throw new Error('附加供应商凭据状态无效。')
      normalized.additional_secrets_configured = { ...provider.additional_secrets_configured }
    }
    byId.set(provider.id, normalized)
  }
  if (PROVIDER_IDS.some(id => !byId.has(id))) throw new Error('供应商设置不完整。')
  const providers = [...byId.values()]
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
    providers: Object.fromEntries(normalized.providers.map(({ id, ...provider }) => [id, {
      ...provider,
      api_key: '',
      clear_api_key: false,
      secrets: Object.fromEntries(PROVIDER_SECRET_FIELDS.map(key => [key, ''])),
      additional_secrets: {},
      clear_secrets: [],
      models: provider.models,
    }])),
  }
}

export function providerSettingsPayload(draft) {
  const providers = Object.keys(draft.providers).map(id => {
    const source = draft.providers[id]
    const provider = {
      id,
      base_url: source.base_url.trim(),
      models: source.models.map(normalizeModel),
    }
    if (source.source !== undefined) provider.source = source.source
    for (const key of PROVIDER_CONFIG_FIELDS) if (source[key] !== undefined) provider[key] = source[key].trim()
    if (source.endpoint_is_full_url !== undefined) provider.endpoint_is_full_url = source.endpoint_is_full_url
    if (source.template_values !== undefined) provider.template_values = { ...source.template_values }
    if (source.api_key.trim()) provider.api_key = source.api_key.trim()
    else if (source.clear_api_key) provider.clear_api_key = true
    const secrets = {}
    for (const key of PROVIDER_SECRET_FIELDS) {
      const text = source.secrets?.[key]?.trim()
      if (!text) continue
      if (key === 'custom_headers') {
        let parsed
        try { parsed = JSON.parse(text) } catch { throw new Error('自定义请求头必须是 JSON 对象。') }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
          || Object.values(parsed).some(value => typeof value !== 'string')) throw new Error('自定义请求头必须是字符串值的 JSON 对象。')
        secrets[key] = parsed
      } else secrets[key] = text
    }
    if (Object.keys(secrets).length) provider.secrets = secrets
    const additionalSecrets = Object.fromEntries(Object.entries(source.additional_secrets || {}).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()]))
    if (Object.keys(additionalSecrets).length) provider.additional_secrets = additionalSecrets
    if (source.clear_secrets?.length) provider.clear_secrets = [...source.clear_secrets]
    return provider
  })
  const activeProvider = draft.active_provider || null
  const activeModel = draft.active_model.trim() || null
  normalizeProviderSettings({ active_provider: activeProvider, active_model: activeModel,
    providers: providers.map(provider => {
      const { api_key, secrets, additional_secrets, clear_secrets, clear_api_key, ...config } = provider
      return { ...config, api_key_configured: clear_api_key ? false : draft.providers[provider.id].api_key_configured || Boolean(api_key) }
    }) })
  return {
    active_provider: activeProvider,
    active_model: activeModel,
    providers: Object.fromEntries(providers.map(provider => [provider.id, Object.fromEntries(
      Object.entries(provider).filter(([key]) => key !== 'id'),
    )])),
  }
}
