const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const PROVIDER_IDS = ['openai', 'claude', 'compatible'];
const COMPATIBLE_SOURCE_IDS = ['newapi', 'custom_gateway', 'custom'];
const DEFAULT_BASE_URLS = { openai: 'https://api.openai.com/v1', claude: 'https://api.anthropic.com', compatible: '' };
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MODELS = 2000;
const MAX_MODEL_ID_LENGTH = 256;
const MODEL_ID = /^[^\u0000-\u001f\u007f]{1,256}$/u;
const METADATA_NOTE = '仅展示供应商模型接口明确提供的上下文和能力信息；未提供的项目以“未提供”标记，不根据模型名称推测。';

function providerError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function emptyProviderState() {
  return {
    version: 1,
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
    try { const decoded = decodeURIComponent(segment); return decoded === '.' || decoded === '..' || /[\\/\u0000-\u001f]/.test(decoded); }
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
  return validateCompatibleBaseUrl(value);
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
  for (const key of ['context_window', 'max_input_tokens']) {
    const value = item[key];
    if (value !== null && value !== undefined
      && (!Number.isSafeInteger(value) || value < 1 || value > 100_000_000)) {
      throw providerError(400, '模型上下文长度无效。');
    }
    numericMetadata[key] = value ?? null;
  }
  const booleanMetadata = ['thinking', 'vision'];
  for (const key of booleanMetadata) {
    if (item[key] !== null && item[key] !== undefined && typeof item[key] !== 'boolean') {
      throw providerError(400, '模型能力信息无效。');
    }
  }
  const source = item.metadata_source === 'provider' ? 'provider' : 'unavailable';
  return {
    id,
    display_name: displayName,
    ...numericMetadata,
    thinking: item.thinking ?? null,
    vision: item.vision ?? null,
    metadata_source: source,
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
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1
    || Object.keys(value).length !== 4 || !value.providers || typeof value.providers !== 'object' || Array.isArray(value.providers)
    || Object.keys(value.providers).length !== PROVIDER_IDS.length || PROVIDER_IDS.some(id => !Object.hasOwn(value.providers, id))) {
    throw new Error('Invalid provider settings schema.');
  }
  const normalized = emptyProviderState();
  for (const id of PROVIDER_IDS) {
    const config = value.providers[id];
    if (!config || typeof config !== 'object' || Array.isArray(config) || typeof config.api_key !== 'string'
      || config.api_key.length > 8192 || typeof config.base_url !== 'string') throw new Error('Invalid provider configuration.');
    normalized.providers[id] = {
      base_url: normalizeBaseUrl(id, config.base_url),
      api_key: config.api_key,
      models: normalizeModels(config.models),
    };
    if (id === 'compatible') {
      const source = config.source === undefined ? 'custom' : config.source;
      const name = config.name === undefined ? '' : config.name;
      if (!COMPATIBLE_SOURCE_IDS.includes(source) || typeof name !== 'string'
        || Array.from(name.trim()).length > 80 || /[\u0000-\u001f\u007f]/u.test(name)) {
        throw new Error('Invalid custom provider source or name.');
      }
      normalized.providers[id].source = source;
      normalized.providers[id].name = name.trim();
    }
  }
  if (value.active_provider !== null && !PROVIDER_IDS.includes(value.active_provider)) throw new Error('Invalid active provider.');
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
    providers: PROVIDER_IDS.map(id => ({
      id,
      base_url: current.providers[id].base_url,
      ...(id === 'compatible' ? { source: current.providers[id].source, name: current.providers[id].name } : {}),
      api_key_configured: Boolean(current.providers[id].api_key),
      models: current.providers[id].models.map(model => ({ ...model })),
    })),
  };
}

function createProviderSettingsStore({ filePath, fetchImpl = globalThis.fetch }) {
  let current = emptyProviderState();
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) throw new Error('Invalid provider settings file.');
    current = normalizeSavedState(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('供应商配置文件无法安全读取，请检查文件权限和内容后再启动。');
  }

  function get() { return publicState(current); }

  function put(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 3 || !Object.hasOwn(value, 'active_provider')
      || !Object.hasOwn(value, 'active_model') || !Object.hasOwn(value, 'providers')
      || !value.providers || typeof value.providers !== 'object' || Array.isArray(value.providers)
      || Object.keys(value.providers).length !== PROVIDER_IDS.length
      || PROVIDER_IDS.some(id => !Object.hasOwn(value.providers, id))) {
      throw providerError(400, '请提交完整的供应商、模型和配置。');
    }
    const candidate = emptyProviderState();
    candidate.active_provider = value.active_provider;
    candidate.active_model = value.active_model;
    for (const id of PROVIDER_IDS) {
      const input = value.providers[id];
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw providerError(400, '供应商配置格式无效。');
      const oldKey = current.providers[id].api_key;
      if (input.api_key !== undefined && typeof input.api_key !== 'string') throw providerError(400, 'API Key 格式无效。');
      if (input.api_key && input.api_key.length > 8192) throw providerError(400, 'API Key 长度超出限制。');
      if (input.clear_api_key !== undefined && typeof input.clear_api_key !== 'boolean') throw providerError(400, 'API Key 清除选项无效。');
      const key = input.clear_api_key ? '' : (input.api_key ? input.api_key : oldKey);
      candidate.providers[id] = {
        base_url: normalizeBaseUrl(id, input.base_url),
        api_key: key,
        models: normalizeModels(input.models),
      };
      if (id === 'compatible') {
        const source = input.source === undefined ? current.providers[id].source : input.source;
        const name = input.name === undefined ? current.providers[id].name : input.name;
        if (!COMPATIBLE_SOURCE_IDS.includes(source) || typeof name !== 'string'
          || Array.from(name.trim()).length > 80 || /[\u0000-\u001f\u007f]/u.test(name)) {
          throw providerError(400, '自定义供应商来源或名称无效。');
        }
        candidate.providers[id].source = source;
        candidate.providers[id].name = name.trim();
      }
    }
    const normalized = normalizeSavedState(candidate);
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
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || !PROVIDER_IDS.includes(input.provider)) throw providerError(400, '请选择有效的供应商。');
    const id = input.provider;
    const saved = current.providers[id];
    const baseUrl = normalizeBaseUrl(id, input.base_url === undefined ? saved.base_url : input.base_url);
    const apiKey = typeof input.api_key === 'string' && input.api_key ? input.api_key : saved.api_key;
    if (!apiKey) throw providerError(400, '请先填写 API Key 并保存，或在当前表单中输入 API Key 后获取模型。');
    if (apiKey.length > 8192) throw providerError(400, 'API Key 长度超出限制。');
    const models = await retrieveProviderModels({ id, baseUrl, apiKey, fetchImpl });
    return { provider: id, models, metadata_note: METADATA_NOTE };
  }

  return { get, put, fetchModels };
}

function modelMetadata(item) {
  const source = item && typeof item === 'object' ? item : {};
  const capabilities = source.capabilities && typeof source.capabilities === 'object' ? source.capabilities : {};
  const modalities = Array.isArray(source.input_modalities) ? source.input_modalities : [];
  const numericFields = ['context_window', 'context_length', 'max_context_tokens', 'contextWindow'];
  let contextWindow = null;
  for (const key of numericFields) {
    if (Number.isSafeInteger(source[key]) && source[key] > 0 && source[key] <= 100_000_000) { contextWindow = source[key]; break; }
  }
  const maxInputTokens = Number.isSafeInteger(source.max_input_tokens) && source.max_input_tokens > 0
    && source.max_input_tokens <= 100_000_000 ? source.max_input_tokens : null;
  const candidates = {
    thinking: [source.thinking, source.supports_thinking, source.reasoning, source.supports_reasoning,
      capabilities.thinking, capabilities.reasoning, capabilities.thinking?.supported],
    vision: [source.vision, source.supports_vision, capabilities.vision, capabilities.image_input?.supported,
      modalities.includes('image') ? true : undefined],
  };
  const result = { context_window: contextWindow, max_input_tokens: maxInputTokens, thinking: null, vision: null };
  for (const [key, values] of Object.entries(candidates)) {
    const explicit = values.find(value => typeof value === 'boolean');
    if (typeof explicit === 'boolean') result[key] = explicit;
  }
  const provided = contextWindow !== null || maxInputTokens !== null || result.thinking !== null || result.vision !== null;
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

async function readJsonLimited(response, maxBytes = 2 * 1024 * 1024) {
  if (!response.ok) {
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
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw providerError(502, '供应商模型列表响应过大。');
    try { return JSON.parse(buffer.toString('utf8')); } catch { throw providerError(502, '供应商返回了无效的模型列表。'); }
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw providerError(502, '供应商模型列表响应过大。');
    }
    chunks.push(Buffer.from(value));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw providerError(502, '供应商返回了无效的模型列表。'); }
}

function endpointFor(provider, baseUrl, cursor) {
  if (provider === 'claude') {
    const url = new URL(`${baseUrl}/v1/models`);
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('after_id', cursor);
    return url.toString();
  }
  const suffix = baseUrl.endsWith('/v1') ? '/models' : '/v1/models';
  const url = new URL(`${baseUrl}${suffix}`);
  return url.toString();
}

async function retrieveProviderModels({ id, baseUrl, apiKey, fetchImpl }) {
  if (typeof fetchImpl !== 'function') throw providerError(502, '当前运行环境无法获取供应商模型。');
  const models = [];
  let cursor = '';
  const maxPages = id === 'claude' ? 10 : 1;
  try {
    for (let page = 0; page < maxPages; page += 1) {
      const headers = { accept: 'application/json' };
      if (id === 'claude') {
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else headers.authorization = `Bearer ${apiKey}`;
      const response = await fetchImpl(endpointFor(id, baseUrl, cursor), {
        method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      const payload = await readJsonLimited(response);
      models.push(...normalizeRemoteModels(payload));
      if (models.length > MAX_MODELS) throw providerError(502, '供应商返回的模型数量超出限制。');
      if (id !== 'claude' || payload.has_more !== true || typeof payload.last_id !== 'string' || !payload.last_id) break;
      cursor = payload.last_id;
    }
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
  retrieveProviderModels,
  validateCompatibleBaseUrl,
};
