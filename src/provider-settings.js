const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { createModelReferenceLookup, normalizeModelReference } = require('./model-reference');

const PROVIDER_IDS = ['openai', 'claude', 'compatible'];
const COMPATIBLE_SOURCE_IDS = ['newapi', 'custom_gateway', 'custom'];
const DEFAULT_BASE_URLS = { openai: 'https://api.openai.com/v1', claude: 'https://api.anthropic.com', compatible: '' };
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LEGACY_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MODELS = 2000;
const MAX_TOTAL_MODELS = 4000;
const MAX_PROVIDERS = 128;
const INSTANCE_ID = /^[a-z][a-z0-9_-]{0,79}$/;
const PROTOCOLS = ['openai', 'openai-responses', 'anthropic', 'gemini', 'ollama', 'azure', 'bedrock', 'account'];
const AUTH_TYPES = ['bearer', 'api-key', 'x-api-key', 'google-api-key', 'none', 'aws-sigv4', 'oauth'];
const SECRET_FIELDS = ['aws_access_key_id', 'aws_secret_access_key', 'aws_session_token', 'custom_headers'];
const PUBLIC_FIELDS = ['preset_id', 'name', 'protocol', 'auth_type', 'models_url', 'website_url', 'notes', 'region', 'api_version', 'endpoint_is_full_url', 'protocol_detail', 'template_values'];
const SECRET_TEMPLATE_FIELDS = ['apiKey', 'GEMINI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'accessKeyId', 'secretAccessKey',
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_API_KEY'];
const MAX_MODEL_ID_LENGTH = 256;
const MODEL_ID = /^[^\u0000-\u001f\u007f]{1,256}$/u;
const METADATA_NOTE = '供应商确认值优先；未提供的能力保持未知。models.dev 仅作单独标注的参考，不代表当前接口支持，不根据模型名称推测。';

function providerError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function emptyProviderState() {
  return {
    version: 2,
    active_provider: null,
    active_model: null,
    providers: {
      openai: { base_url: DEFAULT_BASE_URLS.openai, api_key: '', models: [] },
      claude: { base_url: DEFAULT_BASE_URLS.claude, api_key: '', models: [] },
      compatible: { source: 'custom', name: '', base_url: '', api_key: '', models: [] },
    },
  };
}

function isPrivateIpv4(hostname) {
  const octets = hostname.split('.').map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  return octets[0] === 10 || octets[0] === 127
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

function isPrivateIpv6(hostname) {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd');
}

function ipv6Groups(hostname) {
  let address = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (address.includes('.')) {
    const index = address.lastIndexOf(':');
    const octets = address.slice(index + 1).split('.').map(Number);
    if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return null;
    address = `${address.slice(0, index + 1)}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right].map(value => Number.parseInt(value, 16));
  return groups.length === 8 && groups.every(value => Number.isInteger(value) && value >= 0 && value <= 0xffff) ? groups : null;
}

function isBlockedLiteralHost(hostname, protocol) {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(normalized) === 4) {
    const octets = normalized.split('.').map(Number);
    return octets[0] === 0 || (octets[0] === 169 && octets[1] === 254) || octets[0] >= 224
      || (protocol === 'https:' && octets[0] === 127);
  }
  if (net.isIP(normalized) === 6) {
    const groups = ipv6Groups(normalized);
    if (!groups) return true;
    const mappedIpv4 = groups.slice(0, 5).every(value => value === 0) && groups[5] === 0xffff;
    if (mappedIpv4) {
      const octets = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255];
      return octets[0] === 0 || (octets[0] === 169 && octets[1] === 254) || octets[0] >= 224
        || (protocol === 'https:' && octets[0] === 127);
    }
    const first = groups[0];
    const unspecified = groups.every(value => value === 0);
    const loopback = groups.slice(0, 7).every(value => value === 0) && groups[7] === 1;
    const ipv4Compatible = groups.slice(0, 6).every(value => value === 0);
    return unspecified || ipv4Compatible && protocol === 'https:' || (protocol === 'https:' && loopback)
      || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  return false;
}

function validateCompatibleBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
    throw providerError(400, '请填写有效的兼容接口基础地址。');
  }
  if (/[{}<>]/.test(value)) throw providerError(400, '请先填写供应商地址中的占位参数。');
  if (/[\\\u0000-\u001f\u007f]/u.test(value)
    || /\/(?:\.|%2e)(?:\.|%2e)?(?:\/|[?#]|$)/i.test(value)) throw providerError(400, '兼容接口路径无效。');
  let url;
  try { url = new URL(value.trim()); } catch { throw providerError(400, '兼容接口地址格式无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw providerError(400, '兼容接口地址必须使用 HTTPS，或使用受信任内网的 HTTP 地址，且不能包含账号、查询参数或片段。');
  }
  const hostname = url.hostname.toLowerCase();
  const classificationHost = hostname.replace(/\.$/, '');
  if (isBlockedLiteralHost(classificationHost, url.protocol)) throw providerError(400, '兼容接口地址不能使用未指定、回环或链路本地目标。');
  const addressType = net.isIP(classificationHost.replace(/^\[|\]$/g, ''));
  const localName = classificationHost === 'localhost' || classificationHost.endsWith('.localhost')
    || classificationHost.endsWith('.local') || classificationHost === 'host.docker.internal';
  if (url.protocol === 'https:' && (classificationHost === 'localhost' || classificationHost.endsWith('.localhost'))) {
    throw providerError(400, '兼容接口地址不能通过 HTTPS 指向本地回环主机。');
  }
  if (url.protocol === 'http:' && !(localName || (addressType === 4 && isPrivateIpv4(classificationHost))
    || (addressType === 6 && isPrivateIpv6(classificationHost)))) {
    throw providerError(400, '兼容接口使用 HTTP 时仅允许回环或私有内网地址。');
  }
  const pathSegments = url.pathname.split('/').filter(Boolean);
  if (pathSegments.some(segment => {
    try {
      let decoded = segment;
      for (let level = 0; level < 3; level += 1) {
        const next = decodeURIComponent(decoded);
        if (next === '.' || next === '..' || /[\\/\u0000-\u001f\u007f{}<>]/.test(next)) return true;
        if (next === decoded) return false;
        decoded = next;
      }
      return /%[a-f0-9]{2}/i.test(decoded);
    }
    catch { return true; }
  })) throw providerError(400, '兼容接口路径无效。');
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString().replace(/\/$/, '');
}

function normalizeBaseUrl(provider, value) {
  if (provider === 'openai' || provider === 'claude') {
    const expected = DEFAULT_BASE_URLS[provider];
    if (value !== undefined && value !== '' && value !== expected) {
      throw providerError(400, `${provider === 'openai' ? 'OpenAI' : 'Claude'} 官方接口地址由供应商类型固定。`);
    }
    return expected;
  }
  return value === '' ? '' : validateCompatibleBaseUrl(value);
}

function objectRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function textField(value, label, limit, fallback = '') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || Array.from(value.trim()).length > limit
    || /[\u0000-\u001f\u007f]/u.test(value)) throw providerError(400, `${label}格式无效。`);
  return value.trim();
}

function validateModelsUrl(value, baseUrl) {
  if (value === '' || value === undefined) return '';
  if (typeof value !== 'string' || value.length > 2048) throw providerError(400, '模型列表地址格式无效。');
  let url;
  try { url = new URL(value.trim()); } catch { throw providerError(400, '模型列表地址格式无效。'); }
  if (url.username || url.password || url.hash || !baseUrl || url.origin !== new URL(baseUrl).origin) {
    throw providerError(400, '模型列表地址必须与 API 基础地址同源，且不能包含账号或片段。');
  }
  validateCompatibleBaseUrl(value.split('?')[0]);
  for (const [key, parameter] of url.searchParams) {
    if (/(?:key|token|auth|signature|password|credential|secret)/i.test(key)
      || key.length > 80 || parameter.length > 512 || /[\u0000-\u001f\u007f]/u.test(key + parameter)) {
      throw providerError(400, '模型列表地址不能包含密钥或认证查询参数。');
    }
  }
  const query = url.search;
  url.search = '';
  const safe = validateCompatibleBaseUrl(url.toString());
  return safe + query;
}

function normalizeCustomHeaders(value) {
  let headers = value;
  if (typeof headers === 'string') {
    try { headers = JSON.parse(headers); } catch { throw providerError(400, '自定义请求头必须是 JSON 对象。'); }
  }
  if (!objectRecord(headers) || Object.keys(headers).length > 24) throw providerError(400, '自定义请求头格式无效或条目过多。');
  const normalized = {};
  const reserved = /^(?:host|content-length|connection|cookie|set-cookie|transfer-encoding|trailer|te|upgrade|expect|accept-encoding|proxy-.*|sec-.*|x-forwarded-.*|forwarded|x-amz-.*)$/i;
  for (const [name, content] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]{1,80}$/i.test(name) || reserved.test(key)
      || typeof content !== 'string' || content.length > 8192 || /[\r\n\u0000-\u001f\u007f]/u.test(content)) {
      throw providerError(400, '自定义请求头包含无效或保留字段。');
    }
    if (Object.hasOwn(normalized, key)) throw providerError(400, '自定义请求头名称重复。');
    Object.defineProperty(normalized, key, { value: content, enumerable: true, configurable: true, writable: true });
  }
  return normalized;
}

function normalizeTemplateValues(value) {
  if (value === undefined) return {};
  if (!objectRecord(value) || Object.keys(value).length > 32) throw providerError(400, '模板参数格式无效或条目过多。');
  const result = {};
  for (const [key, content] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(key) || SECRET_TEMPLATE_FIELDS.includes(key) || typeof content !== 'string'
      || content.length > 2048 || /[\u0000-\u001f\u007f]/u.test(content)) throw providerError(400, '模板参数格式无效。');
    Object.defineProperty(result, key, { value: content, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function mergeSecrets(input, previous = {}) {
  if (Object.hasOwn(input.secrets || {}, 'additional_secrets') && !objectRecord(input.secrets.additional_secrets)) {
    throw providerError(400, '附加供应商凭据格式无效。');
  }
  const persistedAdditional = objectRecord(input.secrets?.additional_secrets) ? input.secrets.additional_secrets : {};
  if (Object.hasOwn(input.secrets || {}, 'additional_secrets')) {
    input = { ...input, additional_secrets: { ...persistedAdditional, ...(input.additional_secrets || {}) },
      secrets: Object.fromEntries(Object.entries(input.secrets).filter(([field]) => field !== 'additional_secrets')) };
  }
  if (input.secrets !== undefined && !objectRecord(input.secrets)) throw providerError(400, '供应商凭据格式无效。');
  if (input.additional_secrets !== undefined && !objectRecord(input.additional_secrets)) throw providerError(400, '附加供应商凭据格式无效。');
  if (input.clear_secrets !== undefined && objectRecord(input.clear_secrets)) {
    if (Object.values(input.clear_secrets).some(clear => typeof clear !== 'boolean')) throw providerError(400, '凭据清除选项无效。');
    input = { ...input, clear_secrets: Object.entries(input.clear_secrets).filter(([, clear]) => clear).map(([field]) => field) };
  }
  const additionalPrevious = objectRecord(previous.additional_secrets) ? previous.additional_secrets : {};
  const additionalInput = input.additional_secrets || {};
  const additionalKeys = [...new Set([...Object.keys(additionalPrevious), ...Object.keys(additionalInput)])];
  if (additionalKeys.length > 32 || additionalKeys.some(field => !/^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(field) || !SECRET_TEMPLATE_FIELDS.includes(field))) {
    throw providerError(400, '附加供应商凭据字段无效或条目过多。');
  }
  if (input.clear_secrets !== undefined && (!Array.isArray(input.clear_secrets)
    || input.clear_secrets.some(field => !SECRET_FIELDS.includes(field) && !SECRET_TEMPLATE_FIELDS.includes(field)))) throw providerError(400, '凭据清除选项无效。');
  const secrets = {};
  for (const field of Object.keys(input.secrets || {})) {
    if (!SECRET_FIELDS.includes(field)) throw providerError(400, '不支持的供应商凭据字段。');
  }
  for (const field of SECRET_FIELDS) {
    if (input.clear_secrets?.includes(field)) continue;
    const value = input.secrets?.[field];
    const candidate = value === '' || value === undefined ? previous[field] : value;
    if (candidate === undefined || candidate === '') continue;
    if (field === 'custom_headers') secrets[field] = normalizeCustomHeaders(candidate);
    else {
      if (typeof candidate !== 'string' || candidate.length > 8192 || /[\u0000-\u001f\u007f]/u.test(candidate)) throw providerError(400, '供应商凭据格式无效。');
      secrets[field] = candidate;
    }
  }
  const additional = {};
  for (const field of additionalKeys) {
    if (input.clear_secrets?.includes(field)) continue;
    const value = additionalInput[field];
    const candidate = value === '' || value === undefined ? additionalPrevious[field] : value;
    if (candidate === undefined || candidate === '') continue;
    if (typeof candidate !== 'string' || candidate.length > 8192 || /[\u0000-\u001f\u007f]/u.test(candidate)) throw providerError(400, '附加供应商凭据格式无效。');
    additional[field] = candidate;
  }
  if (Object.keys(additional).length) {
    // Keep additional secret fields in a separate namespace so their values
    // can never collide with the fixed transport credential fields.
    Object.defineProperty(secrets, 'additional_secrets', { value: additional, enumerable: true, configurable: true, writable: true });
  }
  return secrets;
}

function websiteUrl(value) {
  if (!value) return '';
  let url;
  try { url = new URL(value); } catch { throw providerError(400, '供应商网站格式无效。'); }
  if (url.username || url.password) throw providerError(400, '供应商网站不能包含账号。');
  const query = url.search;
  const fragment = url.hash;
  url.search = '';
  url.hash = '';
  return validateCompatibleBaseUrl(url.toString()) + query + fragment;
}

function normalizeProviderConfig(id, input, previous = {}, persisted = false) {
  if (!objectRecord(input)) throw providerError(400, '供应商配置格式无效。');
  if (persisted && (!Object.hasOwn(input, 'api_key') || typeof input.api_key !== 'string'
    || !Object.hasOwn(input, 'base_url') || typeof input.base_url !== 'string'
    || !Object.hasOwn(input, 'models') || !Array.isArray(input.models))) {
    throw providerError(400, '已保存的供应商配置缺少必需字段。');
  }
  if (persisted && ['clear_api_key', 'clear_secrets', 'additional_secrets'].some(field => Object.hasOwn(input, field))) {
    throw providerError(400, '已保存的供应商配置不能包含更新操作字段。');
  }
  if (persisted && (!PROVIDER_IDS.includes(id) || Object.hasOwn(input, 'protocol'))
    && (!PROTOCOLS.includes(input.protocol) || !AUTH_TYPES.includes(input.auth_type)
      || !Object.hasOwn(input, 'secrets') || !objectRecord(input.secrets))) {
    throw providerError(400, '已保存的供应商协议或凭据格式无效。');
  }
  if (input.api_key !== undefined && (typeof input.api_key !== 'string' || input.api_key.length > 8192
    || /[\u0000-\u001f\u007f]/u.test(input.api_key))) throw providerError(400, 'API Key 格式无效或长度超出限制。');
  if (persisted && input.api_key !== undefined && typeof input.api_key !== 'string') throw providerError(400, '已保存的 API Key 格式无效。');
  if (persisted && Object.hasOwn(input, 'secrets') && !objectRecord(input.secrets)) throw providerError(400, '已保存的供应商凭据格式无效。');
  if (input.clear_api_key !== undefined && typeof input.clear_api_key !== 'boolean') throw providerError(400, 'API Key 清除选项无效。');
  const legacy = PROVIDER_IDS.includes(id);
  const extended = !legacy || PUBLIC_FIELDS.some(field => field !== 'name' && Object.hasOwn(input, field))
    || Object.hasOwn(input, 'secrets') || Object.hasOwn(previous, 'protocol');
  const nextProtocol = input.protocol ?? previous.protocol;
  const config = {
    base_url: legacy ? normalizeBaseUrl(id, input.base_url)
      : ['account', 'bedrock'].includes(nextProtocol) && !input.base_url ? '' : validateCompatibleBaseUrl(input.base_url),
    api_key: input.clear_api_key ? '' : (input.api_key || previous.api_key || ''),
    models: normalizeModels(input.models),
  };
  if (id === 'compatible') {
    config.source = input.source === undefined ? (previous.source || 'custom') : input.source;
    config.name = textField(input.name, '自定义供应商来源或名称', 80, previous.name || '');
    if (!COMPATIBLE_SOURCE_IDS.includes(config.source)) throw providerError(400, '自定义供应商来源或名称无效。');
  }
  if (!extended) return config;
  config.preset_id = textField(input.preset_id, '供应商模板', 160, previous.preset_id || 'custom');
  config.name = textField(input.name, '供应商名称', 80, previous.name || '');
  config.protocol = input.protocol ?? previous.protocol ?? (id === 'claude' ? 'anthropic' : 'openai');
  if (!PROTOCOLS.includes(config.protocol)) throw providerError(400, '供应商协议无效。');
  config.auth_type = input.auth_type ?? previous.auth_type ?? (config.protocol === 'anthropic' ? 'x-api-key'
    : config.protocol === 'gemini' ? 'google-api-key' : config.protocol === 'ollama' ? 'none'
      : config.protocol === 'azure' ? 'api-key' : config.protocol === 'bedrock' ? 'aws-sigv4'
        : config.protocol === 'account' ? 'oauth' : 'bearer');
  if (!AUTH_TYPES.includes(config.auth_type) || (config.auth_type === 'aws-sigv4' && config.protocol !== 'bedrock')) throw providerError(400, '供应商认证方式无效。');
  config.models_url = validateModelsUrl(input.models_url ?? previous.models_url ?? '', config.base_url);
  config.endpoint_is_full_url = input.endpoint_is_full_url ?? previous.endpoint_is_full_url ?? false;
  if (typeof config.endpoint_is_full_url !== 'boolean') throw providerError(400, '接口地址模式无效。');
  config.protocol_detail = textField(input.protocol_detail, '协议变体', 160, previous.protocol_detail || config.protocol);
  config.template_values = normalizeTemplateValues(input.template_values ?? previous.template_values);
  const website = textField(input.website_url, '供应商网站', 2048, previous.website_url || '');
  config.website_url = websiteUrl(website);
  const notes = input.notes ?? previous.notes ?? '';
  if (typeof notes !== 'string' || Array.from(notes).length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(notes)) throw providerError(400, '供应商备注格式无效。');
  config.notes = notes.trim();
  config.region = textField(input.region, '区域', 80, previous.region || '');
  if (config.region && !/^[a-z0-9-]{1,80}$/.test(config.region)) throw providerError(400, '供应商区域无效。');
  config.api_version = textField(input.api_version, 'API 版本', 80, previous.api_version || '');
  if (config.api_version && !/^[a-zA-Z0-9._-]{1,80}$/.test(config.api_version)) throw providerError(400, 'API 版本无效。');
  config.secrets = mergeSecrets(input, previous.secrets);
  return config;
}

function normalizeModel(value) {
  const item = typeof value === 'string' ? { id: value } : value;
  if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !MODEL_ID.test(item.id.trim())) {
    throw providerError(400, '模型列表包含无效的模型 ID。');
  }
  const id = item.id.trim();
  const displayName = typeof item.display_name === 'string' && item.display_name.trim()
    ? item.display_name.trim().slice(0, MAX_MODEL_ID_LENGTH) : id;
  const numericMetadata = {};
  for (const key of ['context_window', 'max_input_tokens', 'max_output_tokens']) {
    const value = item[key];
    if (value !== null && value !== undefined
      && (!Number.isSafeInteger(value) || value < 1 || value > 100_000_000)) {
      throw providerError(400, '模型上下文长度无效。');
    }
    numericMetadata[key] = value ?? null;
  }
  const booleanMetadata = ['thinking', 'vision', 'tool_call', 'audio_input'];
  for (const key of booleanMetadata) {
    if (item[key] !== null && item[key] !== undefined && typeof item[key] !== 'boolean') {
      throw providerError(400, '模型能力信息无效。');
    }
  }
  const source = item.metadata_source === 'provider' ? 'provider' : 'unavailable';
  const reference = item.reference == null ? null : normalizeModelReference(item.reference);
  if (reference && reference.model_id !== id) throw providerError(400, '模型参考信息与模型 ID 不一致。');
  return {
    id,
    display_name: displayName,
    ...numericMetadata,
    thinking: item.thinking ?? null,
    vision: item.vision ?? null,
    tool_call: item.tool_call ?? null,
    audio_input: item.audio_input ?? null,
    metadata_source: source,
    ...(reference ? { reference } : {}),
  };
}

function normalizeModels(value) {
  if (!Array.isArray(value) || value.length > MAX_MODELS) throw providerError(400, '模型列表格式无效或条目过多。');
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const model = normalizeModel(item);
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    result.push(model);
  }
  return result;
}

function normalizeSavedState(value) {
  if (!objectRecord(value) || ![1, 2].includes(value.version) || !objectRecord(value.providers)
    || !Object.hasOwn(value, 'active_provider') || !Object.hasOwn(value, 'active_model')
    || Object.keys(value).some(key => !['version', 'active_provider', 'active_model', 'providers'].includes(key))) {
    throw new Error('Invalid provider settings schema.');
  }
  const keys = Object.keys(value.providers);
  if (keys.length > MAX_PROVIDERS || PROVIDER_IDS.some(id => !Object.hasOwn(value.providers, id))
    || keys.some(id => !INSTANCE_ID.test(id))) throw new Error('Invalid provider configuration keys.');
  if (value.version === 1 && (keys.length !== PROVIDER_IDS.length
    || Object.keys(value).length !== 4)) throw new Error('Invalid legacy provider settings schema.');
  const normalized = { version: 2, active_provider: null, active_model: null, providers: {} };
  for (const id of keys) {
    try { normalized.providers[id] = normalizeProviderConfig(id, value.providers[id], {}, true); }
    catch { throw new Error('Invalid provider configuration.'); }
  }
  const totalModels = Object.values(normalized.providers).reduce((sum, provider) => sum + provider.models.length, 0);
  const totalLimit = value.version === 1 ? MAX_MODELS * PROVIDER_IDS.length : MAX_TOTAL_MODELS;
  if (totalModels > totalLimit) throw new Error('供应商模型总数超过 4000 项限制。');
  if (value.active_provider !== null && (typeof value.active_provider !== 'string' || !INSTANCE_ID.test(value.active_provider)
    || !Object.hasOwn(normalized.providers, value.active_provider))) throw new Error('Invalid active provider.');
  if (value.active_model !== null && (typeof value.active_model !== 'string' || !MODEL_ID.test(value.active_model))) throw new Error('Invalid active model.');
  if ((value.active_provider === null) !== (value.active_model === null)) throw new Error('Incomplete active model selection.');
  if (value.active_provider !== null && !normalized.providers[value.active_provider].models.some(model => model.id === value.active_model)) {
    throw new Error('Selected model is not present in the provider model list.');
  }
  normalized.active_provider = value.active_provider;
  normalized.active_model = value.active_model;
  return normalized;
}

function publicState(current) {
  return {
    active_provider: current.active_provider,
    active_model: current.active_model,
    providers: Object.entries(current.providers).map(([id, provider]) => {
      const legacy = PROVIDER_IDS.includes(id) && !Object.hasOwn(provider, 'protocol');
      if (legacy) return { id, base_url: provider.base_url,
        ...(id === 'compatible' ? { source: provider.source, name: provider.name } : {}),
        api_key_configured: Boolean(provider.api_key), models: structuredClone(provider.models) };
      const { api_key, secrets, ...safe } = provider;
      return { id, ...safe, api_key_configured: Boolean(api_key),
        template_values: { ...provider.template_values },
        secrets_configured: Object.fromEntries(SECRET_FIELDS.map(field => [field, Boolean(secrets[field])])),
        additional_secrets_configured: Object.fromEntries(Object.keys(secrets.additional_secrets || {}).map(field => [field, true])),
        models: structuredClone(provider.models) };
    }),
  };
}

function createProviderSettingsStore({ filePath, fetchImpl = globalThis.fetch }) {
  const attachReferences = createModelReferenceLookup({ fetchImpl, readJsonLimited, modelMetadata, awaitWithAbort });
  let current = emptyProviderState();
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_LEGACY_FILE_BYTES) throw new Error('Invalid provider settings file.');
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (saved.version !== 1 && stat.size > MAX_FILE_BYTES) throw new Error('Invalid provider settings file size.');
    current = normalizeSavedState(saved);
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('供应商配置文件无法安全读取，请检查文件权限和内容后再启动。');
  }

  function get() { return publicState(current); }

  function put(value) {
    if (!objectRecord(value) || !Object.hasOwn(value, 'active_provider')
      || !Object.hasOwn(value, 'active_model') || !objectRecord(value.providers)
      || Object.keys(value).some(key => !['active_provider', 'active_model', 'providers'].includes(key))) {
      throw providerError(400, '请提交完整的供应商、模型和配置。');
    }
    const ids = Object.keys(value.providers);
    if (ids.length < PROVIDER_IDS.length || ids.length > MAX_PROVIDERS
      || PROVIDER_IDS.some(id => !Object.hasOwn(value.providers, id))
      || ids.some(id => !INSTANCE_ID.test(id))) throw providerError(400, '供应商配置数量或实例标识无效。');
    const candidate = { version: 2, active_provider: value.active_provider, active_model: value.active_model, providers: {} };
    for (const id of ids) {
      const input = value.providers[id];
      candidate.providers[id] = normalizeProviderConfig(id, input, Object.hasOwn(current.providers, id) ? current.providers[id] : {});
    }
    let normalized;
    try { normalized = normalizeSavedState(candidate); }
    catch (error) { throw providerError(400, error.message); }
    if (Buffer.byteLength(JSON.stringify(normalized), 'utf8') > MAX_FILE_BYTES) throw providerError(400, '供应商配置总大小超过 1 MiB 限制。');
    const directory = path.dirname(filePath);
    const temporary = path.join(directory, `.provider-settings-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`);
    let descriptor;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.fchmodSync(descriptor, 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(normalized), 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, filePath);
      fs.chmodSync(filePath, 0o600);
    } catch {
      throw providerError(503, '暂时无法保存供应商配置，请检查持久化存储后重试。');
    } finally {
      if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} }
      try { fs.unlinkSync(temporary); } catch {}
    }
    current = normalized;
    return get();
  }

  async function fetchModels(input) {
    if (!objectRecord(input) || typeof input.provider !== 'string' || !INSTANCE_ID.test(input.provider)) throw providerError(400, '请选择有效的供应商。');
    if (input.include_reference !== undefined && typeof input.include_reference !== 'boolean') throw providerError(400, '模型参考信息选项无效。');
    const id = input.provider;
    const saved = Object.hasOwn(current.providers, id) ? current.providers[id] : {};
    const config = normalizeProviderConfig(id, { ...saved, ...input, models: saved.models || [] }, saved);
    if (config.protocol === 'account') throw providerError(400, '此供应商需要专用账号登录；请手动添加模型，当前页面不会执行账号授权。');
    const signal = AbortSignal.timeout(10_000);
    const models = await retrieveProviderModels({ id, config, fetchImpl, signal });
    if (!input.include_reference) return { provider: id, models, metadata_note: METADATA_NOTE };
    const reference = await attachReferences(models, config.base_url, signal);
    return { provider: id, models: reference.models, metadata_note: METADATA_NOTE
      + (reference.status === 'unavailable' ? '参考目录暂时不可用，已保留供应商列表。' : '') };
  }

  async function generateReply(messages) {
    const id = current.active_provider;
    const model = current.active_model;
    if (!id || !model || !Object.hasOwn(current.providers, id)) throw providerError(400, '请先在供应商设置中选择当前供应商和模型。');
    const config = structuredClone(current.providers[id]);
    return retrieveProviderReply({ id, config, model, messages, fetchImpl });
  }

  function replyConfigurationStatus() {
    const id = current.active_provider;
    const model = current.active_model;
    if (!id || !model || !Object.hasOwn(current.providers, id)) return { ready: false, error: '请先选择当前供应商和模型。' };
    try {
      const config = structuredClone(current.providers[id]);
      const protocol = protocolFor(id, config);
      if (!PROTOCOLS.includes(protocol) || protocol === 'account') throw providerError(400, '此供应商需要专用账号授权，暂不支持自动对话。');
      const endpoint = inferenceEndpoint(id, config, model);
      const body = JSON.stringify(inferencePayload(protocol, model, [{ role: 'user', content: 'test' }]));
      inferenceHeaders(id, config, endpoint, body);
      return { ready: true };
    } catch (error) {
      return { ready: false, error: error.message || '当前供应商暂不支持自动对话。' };
    }
  }

  return { get, put, fetchModels, generateReply, replyConfigurationStatus };
}

function modelMetadata(item) {
  const source = objectRecord(item) ? item : {};
  const capabilities = objectRecord(source.capabilities) ? source.capabilities : {};
  const positive = values => values.find(value => Number.isSafeInteger(value) && value > 0 && value <= 100_000_000) ?? null;
  const contextWindow = positive([source.context_window, source.context_length, source.max_context_tokens, source.contextWindow,
    source.limit?.context, source.limits?.context_window, source.top_provider?.context_length]);
  const maxInputTokens = positive([source.max_input_tokens, source.maxInputTokens, source.inputTokenLimit,
    source.max_input_length, source.limit?.input, source.limits?.max_input_tokens]);
  const maxOutputTokens = positive([source.max_output_tokens, source.maxOutputTokens, source.outputTokenLimit,
    source.limit?.output, source.limits?.max_output_tokens, source.top_provider?.max_completion_tokens]);
  const stringList = value => Array.isArray(value) && value.length > 0 && value.length <= 128
    && value.every(item => typeof item === 'string' && item.trim() && item.length <= 128)
    ? value.map(item => item.trim().toLowerCase()) : null;
  const modalities = [source.input_modalities, source.inputModalities, source.modalities?.input,
    source.architecture?.input_modalities, source.input].map(stringList).find(Boolean);
  const capabilityList = stringList(source.capabilities);
  const parameters = stringList(source.supported_parameters);
  const candidates = {
    thinking: [source.thinking, source.supports_thinking, source.reasoning, source.supports_reasoning,
      source.supportsReasoning, capabilities.thinking, capabilities.reasoning,
      source.thinking?.supported, source.reasoning?.supported, capabilities.thinking?.supported, capabilities.reasoning?.supported,
      capabilityList ? capabilityList.includes('thinking') || capabilityList.includes('reasoning') : undefined,
      parameters?.some(value => ['reasoning', 'reasoning_effort', 'thinking', 'thinking_budget', 'reasoning_budget'].includes(value)) ? true : undefined],
    vision: [source.vision, source.supports_vision, source.supportsImage, source.supports_image, source.supportsImages,
      capabilities.vision, capabilities.vision?.supported, capabilities.image_input, capabilities.image_input?.supported,
      modalities ? modalities.includes('image') : undefined,
      capabilityList ? capabilityList.includes('vision') || capabilityList.includes('image') : undefined],
    tool_call: [source.tool_call, source.supports_tools, source.supportsToolCall, source.supports_function_calling,
      capabilities.tool_call, capabilities.tools, capabilities.tool_call?.supported, capabilities.tools?.supported,
      capabilityList?.some(value => ['tools', 'tool_use', 'tool_call', 'function_calling'].includes(value)) ? true : undefined,
      parameters?.some(value => ['tools', 'tool_choice', 'functions', 'function_call'].includes(value)) ? true : undefined],
    audio_input: [source.audio_input, source.supports_audio_input, source.supportsAudioInput,
      capabilities.audio_input, capabilities.audio_input?.supported, modalities ? modalities.includes('audio') : undefined],
  };
  const result = { context_window: contextWindow, max_input_tokens: maxInputTokens, max_output_tokens: maxOutputTokens,
    thinking: null, vision: null, tool_call: null, audio_input: null };
  for (const [key, values] of Object.entries(candidates)) {
    const explicit = values.find(value => typeof value === 'boolean');
    if (typeof explicit === 'boolean') result[key] = explicit;
  }
  const provided = Object.values(result).some(value => value !== null);
  return { ...result, metadata_source: provided ? 'provider' : 'unavailable' };
}

function normalizeRemoteModels(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.data)) {
    throw providerError(502, '供应商返回的模型列表格式无效。');
  }
  const models = [];
  for (const item of payload.data) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
    const metadata = modelMetadata(item);
    try {
      models.push(normalizeModel({
        id: item.id,
        display_name: typeof item.display_name === 'string' ? item.display_name : (typeof item.name === 'string' ? item.name : item.id),
        ...metadata,
      }));
    } catch { /* Invalid provider entries are skipped rather than trusted. */ }
  }
  return models;
}

function awaitWithAbort(promise, signal, cancel) {
  if (!signal) return Promise.resolve(promise);
  if (signal.aborted) {
    try { Promise.resolve(cancel?.()).catch(() => {}); } catch {}
    return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      try { Promise.resolve(cancel?.()).catch(() => {}); } catch {}
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function readJsonLimited(response, maxBytes = 2 * 1024 * 1024, signal) {
  if (!response.ok) {
    try { Promise.resolve(response.body?.cancel?.()).catch(() => {}); } catch {}
    const statusCode = response.status === 401 || response.status === 403 ? 401
      : response.status === 429 ? 429
        : response.status >= 500 ? 502 : 400;
    const message = statusCode === 401 ? '供应商拒绝了 API Key，请检查凭据。'
      : statusCode === 429 ? '供应商请求过于频繁，请稍后重试。'
        : '获取模型失败，请检查供应商地址和凭据。';
    throw providerError(statusCode, message);
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = Buffer.from(await awaitWithAbort(response.arrayBuffer(), signal, () => response.body?.cancel?.()));
    if (buffer.length > maxBytes) throw providerError(502, '供应商模型列表响应过大。');
    try { return JSON.parse(buffer.toString('utf8')); } catch { throw providerError(502, '供应商返回了无效的模型列表。'); }
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await awaitWithAbort(reader.read(), signal, () => reader.cancel());
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
      throw providerError(502, '供应商模型列表响应过大。');
    }
    chunks.push(Buffer.from(value));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw providerError(502, '供应商返回了无效的模型列表。'); }
}

function protocolFor(id, config) {
  return config.protocol || (id === 'claude' ? 'anthropic' : 'openai');
}

function bedrockEndpoint(region) {
  if (!/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/.test(region)) throw providerError(400, '请填写有效的 AWS 区域。');
  return `https://bedrock.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}`;
}

function endpointFor(id, config, cursor) {
  const protocol = protocolFor(id, config);
  const base = config.base_url;
  let endpoint = config.models_url;
  if (!endpoint && config.endpoint_is_full_url) throw providerError(400, '此配置保存的是完整推理地址；请填写同源模型列表地址，或手动添加模型。');
  if (!endpoint) {
    if (protocol === 'bedrock') endpoint = bedrockEndpoint(config.region) + '/foundation-models';
    else if (protocol === 'anthropic') endpoint = base + (base.endsWith('/v1') ? '/models' : '/v1/models');
    else if (protocol === 'gemini') endpoint = base + (/\/v\d+(?:beta\d*|alpha\d*)?$/.test(base) ? '/models' : '/v1beta/models');
    else if (protocol === 'ollama') endpoint = base + (base.endsWith('/api') ? '/tags' : '/api/tags');
    else if (!config.protocol && id === 'compatible') endpoint = base + (base.endsWith('/v1') ? '/models' : '/v1/models');
    else if (protocol === 'azure') endpoint = base + '/models';
    else endpoint = base + '/models';
  }
  const url = new URL(endpoint);
  if (protocol === 'anthropic') {
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('after_id', cursor);
  }
  if (protocol === 'gemini') {
    url.searchParams.set('pageSize', '100');
    if (cursor) url.searchParams.set('pageToken', cursor);
  }
  if (protocol === 'azure' && !url.searchParams.has('api-version')) url.searchParams.set('api-version', config.api_version || '2024-10-21');
  if (protocol === 'bedrock') {
    const official = new URL(bedrockEndpoint(config.region));
    if (url.origin !== official.origin || url.pathname !== '/foundation-models' || url.search) {
      throw providerError(400, 'Bedrock 模型发现仅允许当前区域的官方 foundation-models 接口。');
    }
  }
  return url;
}

function signedBedrockHeaders(url, config, now = new Date()) {
  const secrets = config.secrets || {};
  const extra = secrets.additional_secrets || {};
  const accessKey = secrets.aws_access_key_id || extra.accessKeyId || extra.AWS_ACCESS_KEY_ID;
  const secretKey = secrets.aws_secret_access_key || extra.secretAccessKey || extra.AWS_SECRET_ACCESS_KEY;
  if (!accessKey || !secretKey) throw providerError(400, '获取 Bedrock 模型需要 AWS Access Key ID 和 Secret Access Key；也可手动添加模型。');
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash('sha256').update('').digest('hex');
  const headers = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const sessionToken = secrets.aws_session_token || extra.AWS_SESSION_TOKEN;
  if (sessionToken) headers['x-amz-security-token'] = sessionToken;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map(name => `${name}:${headers[name].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = ['GET', url.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${config.region}/bedrock/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n');
  const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, date), config.region), 'bedrock'), 'aws4_request');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${hmac(signingKey, stringToSign).toString('hex')}`;
  delete headers.host;
  return headers;
}

function headersFor(id, config, url) {
  const protocol = protocolFor(id, config);
  const extra = config.secrets?.additional_secrets || {};
  const key = config.api_key || extra.apiKey || (protocol === 'gemini' ? extra.GEMINI_API_KEY
    : protocol === 'anthropic' ? extra.ANTHROPIC_API_KEY || extra.ANTHROPIC_AUTH_TOKEN : '');
  const auth = config.auth_type || (protocol === 'anthropic' ? 'x-api-key' : protocol === 'gemini' ? 'google-api-key'
    : protocol === 'ollama' ? 'none' : protocol === 'azure' ? 'api-key' : protocol === 'bedrock' ? 'aws-sigv4' : 'bearer');
  const headers = { accept: 'application/json', ...(config.secrets?.custom_headers || {}) };
  if (protocol === 'bedrock') {
    if (auth !== 'aws-sigv4') throw providerError(400, 'Bedrock 的基础模型列表需要 AWS 签名凭据；Bearer 仅用于其支持的推理接口，请手动添加模型。');
    return { ...headers, ...signedBedrockHeaders(url, config) };
  }
  if (config.auth_type === 'oauth') throw providerError(400, '此供应商需要专用 OAuth 登录流程；请手动添加模型。');
  if (auth === 'aws-sigv4') throw providerError(400, 'AWS 签名仅用于 Bedrock 协议。');
  if (auth !== 'none' && !key) throw providerError(400, '请填写 API Key 后获取模型。');
  if (auth === 'x-api-key') headers['x-api-key'] = key;
  else if (auth === 'api-key') headers['api-key'] = key;
  else if (auth === 'google-api-key') headers['x-goog-api-key'] = key;
  else if (auth !== 'none') headers.authorization = `Bearer ${key}`;
  if (protocol === 'anthropic') headers['anthropic-version'] = config.api_version || '2023-06-01';
  return headers;
}

function inferenceEndpoint(id, config, model) {
  const protocol = protocolFor(id, config);
  if (protocol === 'account') throw providerError(400, '此供应商需要专用账号授权，暂不支持自动对话。');
  let endpoint;
  if (protocol === 'bedrock') {
    const official = new URL(bedrockEndpoint(config.region).replace('bedrock.', 'bedrock-runtime.'));
    if (config.endpoint_is_full_url && config.base_url) {
      const configured = new URL(config.base_url);
      if (configured.origin !== official.origin) throw providerError(400, 'Bedrock 推理地址必须使用所选区域的 AWS 官方端点。');
      const modelPath = `/model/${encodeURIComponent(model)}/converse`;
      if (configured.pathname !== modelPath) throw providerError(400, 'Bedrock 完整推理地址必须对应所选模型的 Converse 地址。');
      endpoint = configured;
    } else if (config.base_url) {
      const configured = new URL(config.base_url);
      if (configured.origin !== official.origin) throw providerError(400, 'Bedrock 推理地址必须使用所选区域的 AWS 官方端点。');
    }
    if (!endpoint) endpoint = new URL(`${official.pathname.replace(/\/$/, '')}/model/${encodeURIComponent(model)}/converse`, official.origin);
  } else if (config.endpoint_is_full_url) {
    endpoint = new URL(config.base_url);
    if (protocol === 'gemini') {
      endpoint.pathname = endpoint.pathname.replaceAll('{model}', encodeURIComponent(model)).replaceAll('${model}', encodeURIComponent(model));
      if (!endpoint.pathname.includes(encodeURIComponent(model))) throw providerError(400, 'Gemini 完整推理地址需要包含 {model} 占位符。');
    }
  } else {
    const base = config.base_url.replace(/\/+$/, '');
    if (protocol === 'anthropic') endpoint = new URL(`${base}${base.endsWith('/v1') ? '' : '/v1'}/messages`);
    else if (protocol === 'gemini') {
      const versionedBase = /\/v\d+(?:beta\d*|alpha\d*)?$/.test(base) ? base : `${base}/v1beta`;
      endpoint = new URL(`${versionedBase}/models/${encodeURIComponent(model)}:generateContent`);
    } else if (protocol === 'ollama') endpoint = new URL(`${base}${base.endsWith('/api') ? '' : '/api'}/chat`);
    else if (protocol === 'azure') {
      if (/\/openai\/deployments\/[^/]+\/chat\/completions$/i.test(base)) endpoint = new URL(base);
      else {
        const deploymentBase = /\/openai\/deployments\/[^/]+$/i.test(base)
          ? base : /\/openai\/v1$/i.test(base) ? base : `${base}/deployments/${encodeURIComponent(model)}`;
        endpoint = new URL(`${deploymentBase}${deploymentBase.endsWith('/chat/completions') ? '' : '/chat/completions'}`);
      }
    } else if (protocol === 'openai-responses') endpoint = new URL(`${base}${base.endsWith('/responses') ? '' : '/responses'}`);
    else endpoint = new URL(`${base}${base.endsWith('/chat/completions') ? '' : '/chat/completions'}`);
  }
  if (protocol === 'azure' && !endpoint.searchParams.has('api-version')) endpoint.searchParams.set('api-version', config.api_version || '2024-10-21');
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw providerError(400, '供应商推理地址无效。');
  validateCompatibleBaseUrl(endpoint.origin + endpoint.pathname);
  return endpoint;
}

function inferenceHeaders(id, config, endpoint, body) {
  const protocol = protocolFor(id, config);
  const headers = { 'content-type': 'application/json', ...normalizeCustomHeaders(config.secrets?.custom_headers || {}) };
  const extra = config.secrets?.additional_secrets || {};
  const key = config.api_key || extra.apiKey || (protocol === 'gemini' ? extra.GEMINI_API_KEY
    : protocol === 'anthropic' ? extra.ANTHROPIC_API_KEY || extra.ANTHROPIC_AUTH_TOKEN
      : protocol === 'bedrock' ? extra.AWS_BEARER_TOKEN_BEDROCK : '');
  const auth = config.auth_type || (protocol === 'anthropic' ? 'x-api-key' : protocol === 'gemini' ? 'google-api-key'
    : protocol === 'ollama' ? 'none' : protocol === 'azure' ? 'api-key' : protocol === 'bedrock' ? 'aws-sigv4' : 'bearer');
  if (auth === 'oauth') throw providerError(400, '此供应商需要专用 OAuth 授权，暂不支持自动对话。');
  if (protocol === 'bedrock') {
    if (auth === 'aws-sigv4') return { ...headers, ...signedBedrockRequestHeaders(endpoint, config, body) };
    if (auth === 'bearer' && key) { headers.authorization = `Bearer ${key}`; return headers; }
    throw providerError(400, 'Bedrock 对话需要 AWS SigV4 凭据或 Bearer Token。');
  }
  if (auth === 'aws-sigv4') throw providerError(400, 'AWS SigV4 认证仅适用于 Bedrock。');
  if (auth !== 'none' && !key) throw providerError(400, '请先在供应商设置中填写 API Key。');
  if (auth === 'x-api-key') headers['x-api-key'] = key;
  else if (auth === 'api-key') headers['api-key'] = key;
  else if (auth === 'google-api-key') headers['x-goog-api-key'] = key;
  else if (auth !== 'none') headers.authorization = `Bearer ${key}`;
  if (protocol === 'anthropic') headers['anthropic-version'] = config.api_version || '2023-06-01';
  return headers;
}

function signedBedrockRequestHeaders(url, config, body, now = new Date()) {
  const secrets = config.secrets || {};
  const extra = secrets.additional_secrets || {};
  const accessKey = secrets.aws_access_key_id || extra.accessKeyId || extra.AWS_ACCESS_KEY_ID;
  const secretKey = secrets.aws_secret_access_key || extra.secretAccessKey || extra.AWS_SECRET_ACCESS_KEY;
  if (!accessKey || !secretKey) throw providerError(400, 'Bedrock 对话需要 AWS Access Key ID 和 Secret Access Key。');
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash('sha256').update(body).digest('hex');
  const canonicalHeaders = {
    host: url.host,
    'content-type': 'application/json',
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const sessionToken = secrets.aws_session_token || extra.AWS_SESSION_TOKEN;
  if (sessionToken) canonicalHeaders['x-amz-security-token'] = sessionToken;
  const names = Object.keys(canonicalHeaders).sort();
  const canonicalHeaderText = names.map(name => `${name}:${canonicalHeaders[name].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = ['POST', url.pathname, url.searchParams.toString(), canonicalHeaderText, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${config.region}/bedrock/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n');
  const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, date), config.region), 'bedrock'), 'aws4_request');
  return {
    ...Object.fromEntries(Object.entries(canonicalHeaders).filter(([name]) => name !== 'host')),
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${hmac(signingKey, stringToSign).toString('hex')}`,
  };
}

function inferencePayload(protocol, model, messages) {
  if (protocol === 'anthropic') return {
    model, max_tokens: 1024,
    messages: messages.map(({ role, content }) => ({ role, content })),
  };
  if (protocol === 'gemini') return {
    contents: messages.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
    generationConfig: { maxOutputTokens: 1024 },
  };
  if (protocol === 'ollama') return { model, messages, stream: false };
  if (protocol === 'bedrock') return { messages: messages.map(({ role, content }) => ({ role, content: [{ text: content }] })), inferenceConfig: { maxTokens: 1024 } };
  if (protocol === 'openai-responses') return { model, input: messages.map(({ role, content }) => ({ role, content })) , max_output_tokens: 1024 };
  return { model, messages, max_tokens: 1024 };
}

function inferenceText(payload, protocol) {
  let result;
  if (protocol === 'anthropic') result = payload?.content?.filter(item => item?.type === 'text' && typeof item.text === 'string').map(item => item.text).join('');
  else if (protocol === 'gemini') result = payload?.candidates?.[0]?.content?.parts?.filter(item => typeof item?.text === 'string').map(item => item.text).join('');
  else if (protocol === 'ollama') result = payload?.message?.content;
  else if (protocol === 'bedrock') result = payload?.output?.message?.content?.filter(item => typeof item?.text === 'string').map(item => item.text).join('');
  else if (protocol === 'openai-responses') result = payload?.output_text
    || payload?.output?.flatMap(item => item?.content || []).filter(item => item?.type === 'output_text' && typeof item.text === 'string').map(item => item.text).join('');
  else {
    const content = payload?.choices?.[0]?.message?.content;
    result = typeof content === 'string' ? content
      : Array.isArray(content) ? content.filter(item => typeof item?.text === 'string').map(item => item.text).join('') : undefined;
  }
  if (typeof result !== 'string') throw providerError(502, '供应商没有返回可用的文本回复。');
  const text = result.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').trim();
  if (!text) throw providerError(502, '供应商返回了空回复。');
  let bounded = '';
  for (const character of text) {
    if (bounded.length + character.length > 2000) break;
    bounded += character;
  }
  return bounded;
}

async function retrieveProviderReply({ id, config, model, messages, fetchImpl }) {
  if (typeof fetchImpl !== 'function') throw providerError(502, '当前运行环境无法调用供应商。');
  const protocol = protocolFor(id, config);
  if (!PROTOCOLS.includes(protocol)) throw providerError(400, '供应商协议无效。');
  if (protocol === 'account') throw providerError(400, '此供应商需要专用账号授权，暂不支持自动对话。');
  if (!Array.isArray(messages) || !messages.length || messages.length > 20
    || messages.some(item => !item || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string' || !item.content.trim() || item.content.length > 4000)
    || messages.reduce((size, item) => size + item.content.length, 0) > 16_000) throw providerError(400, '对话内容超过安全长度限制。');
  if (config.secrets?.custom_headers !== undefined) config.secrets.custom_headers = normalizeCustomHeaders(config.secrets.custom_headers);
  const endpoint = inferenceEndpoint(id, config, model);
  if (config.base_url) validateCompatibleBaseUrl(config.base_url);
  const payload = inferencePayload(protocol, model, messages);
  const body = JSON.stringify(payload);
  const signal = AbortSignal.timeout(30_000);
  try {
    const response = await awaitWithAbort(fetchImpl(endpoint.toString(), {
      method: 'POST', headers: inferenceHeaders(id, config, endpoint, body), body, redirect: 'error', signal,
    }), signal);
    if (!response.ok) {
      try { Promise.resolve(response.body?.cancel?.()).catch(() => {}); } catch {}
      const statusCode = response.status === 401 || response.status === 403 ? 401 : response.status === 429 ? 429 : 502;
      throw providerError(statusCode, statusCode === 401 ? '供应商拒绝了请求，请检查 API Key。'
        : statusCode === 429 ? '供应商请求过于频繁，请稍后重试。' : '供应商暂时无法生成回复。');
    }
    const raw = await readResponseLimited(response, 1024 * 1024, signal);
    let result;
    try { result = JSON.parse(raw); }
    catch { throw providerError(502, '供应商返回了无效回复。'); }
    return inferenceText(result, protocol);
  } catch (error) {
    if (Number.isInteger(error.statusCode)) throw error;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw providerError(504, '供应商回复超时。');
    throw providerError(502, '暂时无法连接供应商生成回复。');
  }
}

async function readResponseLimited(response, maxBytes, signal) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = Buffer.from(await awaitWithAbort(response.arrayBuffer(), signal, () => response.body?.cancel?.()));
    if (buffer.length > maxBytes) throw providerError(502, '供应商回复响应过大。');
    return buffer.toString('utf8');
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await awaitWithAbort(reader.read(), signal, () => reader.cancel());
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
      throw providerError(502, '供应商回复响应过大。');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function protocolModels(payload, protocol) {
  if (protocol === 'gemini') {
    if (!Array.isArray(payload?.models)) throw providerError(502, '供应商返回的模型列表格式无效。');
    return normalizeRemoteModels({ data: payload.models.map(item => ({ ...item,
      id: typeof item?.name === 'string' ? item.name.replace(/^models\//, '') : undefined,
      display_name: item?.displayName, max_input_tokens: item?.inputTokenLimit,
    })) });
  }
  if (protocol === 'ollama') {
    if (!Array.isArray(payload?.models)) throw providerError(502, '供应商返回的模型列表格式无效。');
    return normalizeRemoteModels({ data: payload.models.map(item => ({ ...item, id: item?.name })) });
  }
  if (protocol === 'bedrock') {
    if (!Array.isArray(payload?.modelSummaries)) throw providerError(502, '供应商返回的模型列表格式无效。');
    return normalizeRemoteModels({ data: payload.modelSummaries.map(item => ({ ...item, id: item?.modelId,
      display_name: item?.modelName, input_modalities: item?.inputModalities?.map(value => String(value).toLowerCase()),
    })) });
  }
  return normalizeRemoteModels(payload);
}

async function enrichOllamaModels(models, { id, config, fetchImpl, signal }) {
  const endpoint = endpointFor(id, config, '');
  if (!endpoint.pathname.endsWith('/api/tags')) return;
  endpoint.pathname = endpoint.pathname.replace(/\/tags$/, '/show');
  const candidates = models.filter(model => model.context_window === null || model.thinking === null
    || model.vision === null || model.tool_call === null).slice(0, 32);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(3, candidates.length) }, async () => {
    while (index < candidates.length && !signal.aborted) {
      const model = candidates[index++];
      const detailSignal = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
      try {
        const response = await awaitWithAbort(fetchImpl(endpoint.toString(), {
          method: 'POST', headers: { ...headersFor(id, config, endpoint), 'content-type': 'application/json' },
          body: JSON.stringify({ model: model.id, verbose: false }), redirect: 'error', signal: detailSignal,
        }), detailSignal);
        const payload = await readJsonLimited(response, 2 * 1024 * 1024, detailSignal);
        const info = objectRecord(payload?.model_info) ? payload.model_info : {};
        const architecture = info['general.architecture'];
        const context = typeof architecture === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(architecture)
          ? info[`${architecture}.context_length`] : undefined;
        const metadata = modelMetadata({ ...payload, context_window: payload?.context_window ?? context });
        for (const key of ['context_window', 'max_input_tokens', 'max_output_tokens', 'thinking', 'vision', 'tool_call', 'audio_input']) {
          if (model[key] === null) model[key] = metadata[key];
        }
        if (metadata.metadata_source === 'provider') model.metadata_source = 'provider';
      } catch { /* Older adapters and failed details retain the list with unknown values. */ }
    }
  }));
}

async function retrieveProviderModels({ id, baseUrl, apiKey, config: inputConfig, fetchImpl, signal = AbortSignal.timeout(10_000) }) {
  if (typeof fetchImpl !== 'function') throw providerError(502, '当前运行环境无法获取供应商模型。');
  const config = inputConfig ? { ...inputConfig, secrets: inputConfig.secrets ? { ...inputConfig.secrets } : {} }
    : { base_url: baseUrl, api_key: apiKey };
  if (config.secrets?.custom_headers !== undefined) config.secrets.custom_headers = normalizeCustomHeaders(config.secrets.custom_headers);
  const protocol = protocolFor(id, config);
  if (protocol === 'account') throw providerError(400, '此供应商需要专用账号登录，请手动添加模型。');
  if (!PROTOCOLS.includes(protocol)) throw providerError(400, '供应商协议无效。');
  if (!config.base_url && protocol !== 'bedrock') throw providerError(400, '请填写 API 基础地址。');
  if (config.base_url) validateCompatibleBaseUrl(config.base_url);
  if (config.models_url) validateModelsUrl(config.models_url, config.base_url);
  const models = [];
  let cursor = '';
  const cursors = new Set();
  const maxPages = protocol === 'anthropic' || protocol === 'gemini' ? 10 : 1;
  try {
    for (let page = 0; page < maxPages; page += 1) {
      const endpoint = endpointFor(id, config, cursor);
      const headers = headersFor(id, config, endpoint);
      const response = await awaitWithAbort(fetchImpl(endpoint.toString(), {
        method: 'GET', headers, redirect: 'error', signal,
      }), signal);
      const payload = await readJsonLimited(response, 2 * 1024 * 1024, signal);
      models.push(...protocolModels(payload, protocol));
      if (models.length > MAX_MODELS) throw providerError(502, '供应商返回的模型数量超出限制。');
      const next = protocol === 'anthropic' && payload.has_more === true ? payload.last_id
        : protocol === 'gemini' ? payload.nextPageToken : '';
      if (!next) break;
      if (typeof next !== 'string' || next.length > 2048 || /[\u0000-\u001f\u007f]/u.test(next)
        || cursors.has(next) || page + 1 === maxPages) throw providerError(502, '供应商模型分页无效或超出限制。');
      cursors.add(next);
      cursor = next;
    }
    if (protocol === 'ollama') await enrichOllamaModels(models, { id, config, fetchImpl, signal });
  } catch (error) {
    if (Number.isInteger(error.statusCode)) throw error;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw providerError(504, '获取模型超时，请检查网络后重试。');
    throw providerError(502, '暂时无法连接供应商模型接口，请检查地址和网络。');
  }
  const seen = new Set();
  return models.filter(model => !seen.has(model.id) && seen.add(model.id));
}

module.exports = {
  DEFAULT_BASE_URLS,
  METADATA_NOTE,
  PROVIDER_IDS,
  createProviderSettingsStore,
  normalizeModel,
  normalizeModels,
  retrieveProviderReply,
  retrieveProviderModels,
  validateCompatibleBaseUrl,
};
