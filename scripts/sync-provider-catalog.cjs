#!/usr/bin/env node
'use strict';

// Rebuild the public, credential-free provider catalog from CC Switch presets.
// Usage: node scripts/sync-provider-catalog.cjs [reference-repo] [output-file]
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const projectRoot = path.resolve(__dirname, '..');
const referenceRoot = path.resolve(process.argv[2] || path.join(projectRoot, '../Cherry-blossoms-api'));
const outputFile = path.resolve(process.argv[3] || path.join(projectRoot, 'shared/provider-catalog.json'));
const referenceRequire = createRequire(path.join(referenceRoot, 'package.json'));
const ts = referenceRequire('typescript');
const parseToml = referenceRequire('smol-toml').parse;
const cache = new Map();

function loadTs(filename) {
  filename = path.resolve(filename);
  if (cache.has(filename)) return cache.get(filename).exports;
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  cache.set(filename, module);
  const localRequire = specifier => {
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return referenceRequire(specifier);
    let resolved = specifier.startsWith('@/') ? path.join(referenceRoot, 'src', specifier.slice(2)) : path.resolve(path.dirname(filename), specifier);
    resolved = [resolved, resolved + '.ts', resolved + '.tsx', path.join(resolved, 'index.ts')].find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    if (!resolved) throw new Error('Cannot resolve ' + specifier + ' from ' + filename);
    return loadTs(resolved);
  };
  const evaluate = vm.runInThisContext('(function(exports, require, module, __filename, __dirname) {\n' + output + '\n})', { filename });
  evaluate(module.exports, localRequire, module, filename, path.dirname(filename));
  return module.exports;
}

const SECRET_KEY = /(api.?key|auth.?token|bearer|secret|password|credential|access.?key.?id|private.?key)/i;
const CAPABILITY_KEY = /(reasoning|thinking|context|compact|token.?limit|max.?tokens|max.?input|input.?tokens|output.?tokens|modalit|capabilit|supports|cost|price|compat|limit|variants?|tool.?call)/i;
const STYLE_KEY = /^(icon|iconColor|theme|backgroundColor|textColor|color)$/i;
const PROTOCOLS = ['openai', 'openai-responses', 'anthropic', 'gemini', 'ollama', 'azure', 'bedrock', 'account'];
const AUTH_TYPES = ['bearer', 'api-key', 'x-api-key', 'google-api-key', 'none', 'aws-sigv4', 'oauth'];
const isCredentialKey = key => SECRET_KEY.test(key) && !/AUTH_MECHANISM$/i.test(key);

function clean(value, key = '') {
  if (isCredentialKey(key) || CAPABILITY_KEY.test(key) || STYLE_KEY.test(key)) return undefined;
  if (Array.isArray(value)) return value.map(item => clean(item)).filter(item => item !== undefined);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    const next = clean(childValue, childKey);
    if (next !== undefined) out[childKey] = next;
  }
  return out;
}

function findValues(root, keys) {
  const found = [];
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(walk);
    for (const [key, child] of Object.entries(value)) {
      if (keys.includes(key) && typeof child === 'string' && child.trim()) found.push(child.trim());
      walk(child);
    }
  };
  walk(root);
  return found;
}

function collectHeaders(config, parsedConfig) {
  const result = {};
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(walk);
    for (const [key, child] of Object.entries(value)) {
      if (/^(headers|extra_headers|custom_headers|requestHeaders)$/i.test(key) && child && typeof child === 'object' && !Array.isArray(child)) {
        for (const [header, headerValue] of Object.entries(child)) {
          if (!SECRET_KEY.test(header) && typeof headerValue === 'string' && headerValue) result[header] = headerValue;
        }
      }
      walk(child);
    }
  };
  walk(config); walk(parsedConfig);
  return result;
}

function parseCodexConfig(preset) {
  if (typeof preset.config !== 'string' || !preset.config.trim()) return null;
  try { return parseToml(preset.config); } catch { return null; }
}

function protocolFor(preset, config, parsed, file) {
  if (PROTOCOLS.includes(preset.protocol)) return preset.protocol;
  const endpoint = endpointFor(preset, config, parsed).value;
  const nativeAccount = !endpoint && (preset.category === 'official' || preset.isOfficial);
  if (nativeAccount || preset.requiresOAuth || /_oauth$/.test(preset.providerType || '') || preset.providerType === 'github_copilot' || /^omo/.test(preset.category || '')) return 'account';
  if (config.api === 'mistral-conversations' || config.provider?.type === 'kimi') return 'account';
  const codex = parsed?.model_providers || {};
  const selected = codex[preset.modelProvider || parsed?.model_provider] || Object.values(codex)[0] || {};
  const format = preset.apiFormat || config.api || config.api_mode || config.provider?.type || config.npm || config.kind || '';
  const formats = {
    anthropic: 'anthropic', 'anthropic-messages': 'anthropic', anthropic_messages: 'anthropic', '@ai-sdk/anthropic': 'anthropic', kimi: 'anthropic',
    openai_chat: 'openai', 'openai-completions': 'openai', chat_completions: 'openai', 'openai-compatible': 'openai', '@ai-sdk/openai-compatible': 'openai',
    openai: 'openai', openai_responses: 'openai-responses', 'openai-responses': 'openai-responses', codex_responses: 'openai-responses', '@ai-sdk/openai': 'openai-responses',
    gemini_native: 'gemini', 'google-generative-ai': 'gemini', 'google-genai': 'gemini', vertexai: 'gemini', '@ai-sdk/google': 'gemini',
    'bedrock-converse-stream': 'bedrock', bedrock_converse: 'bedrock', '@ai-sdk/amazon-bedrock': 'bedrock',
  };
  if (preset.providerType === 'azure' || config.provider?.type === 'azure' || endpoint.includes('.openai.azure.com')) return 'azure';
  if (config.env?.CLAUDE_CODE_USE_BEDROCK === '1') return 'bedrock';
  if (preset.apiFormat && formats[preset.apiFormat]) return formats[preset.apiFormat];
  if (config.provider?.type === 'vertexai') return 'gemini';
  if (config.provider?.type === 'openai') return config.provider.wireApi === 'responses' ? 'openai-responses' : 'openai';
  if (formats[format]) return formats[format];
  if (selected.wire_api) return selected.wire_api === 'responses' ? 'openai-responses' : 'openai';
  if (file === 'geminiProviderPresets.ts') return 'gemini';
  if (file === 'claudeProviderPresets.ts' || file === 'claudeDesktopProviderPresets.ts') return 'anthropic';
  return 'openai';
}

function endpointFor(preset, config, parsed) {
  const env = config?.env || {};
  const provider = config?.provider || {};
  const codex = parsed?.model_providers || {};
  const selectedName = preset.modelProvider || parsed?.model_provider;
  const codexProvider = codex[selectedName] || Object.values(codex)[0] || {};
  const candidates = [preset.baseUrl, preset.baseURL, config?.baseUrl, config?.baseURL, config?.base_url, config?.url, config?.options?.baseURL, config?.options?.baseUrl, provider.base_url, provider.baseUrl, provider.baseURL, env.ANTHROPIC_BASE_URL, env.GOOGLE_GEMINI_BASE_URL, env.OPENAI_BASE_URL, codexProvider.base_url].filter(value => typeof value === 'string' && value.trim());
  return { value: candidates[0] || '', full: typeof config?.url === 'string' && candidates[0] === config.url };
}

function modelIdsFor(preset, config, parsed) {
  const ids = new Set();
  const add = value => { if (typeof value === 'string' && value.trim()) ids.add(value.trim()); };
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const model of value) if (model && typeof model === 'object') add(model.id);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'modelRoutes' && Array.isArray(child)) for (const route of child) add(route?.upstreamModel);
      else if (key === 'models' && Array.isArray(child)) for (const model of child) add(typeof model === 'string' ? model : model?.id);
      else if (key === 'models' && child && typeof child === 'object') for (const [id, model] of Object.entries(child)) add(model?.model || id);
      else if (key === 'modelCatalog' && Array.isArray(child)) for (const model of child) add(model?.model || model?.id);
      else if (/^ANTHROPIC_(?:DEFAULT_)?(?:MODEL|.*_MODEL)$/.test(key) || key === 'GEMINI_MODEL') add(child);
      else if (key === 'defaultModels' && child && typeof child === 'object') for (const models of Object.values(child)) for (const [modelKey, model] of Object.entries(models)) if (/model$/i.test(modelKey)) add(model);
      walk(child);
    }
  };
  walk(preset); walk(config);
  const codexModel = parsed?.model;
  add(codexModel);
  return [...ids].sort();
}

function authFor(preset, protocol, config, headers, file) {
  if (AUTH_TYPES.includes(preset.auth_type)) return preset.auth_type;
  const all = JSON.stringify({ preset, config });
  if (preset.requiresOAuth || /_oauth$/.test(preset.providerType || '') || ['github_copilot', 'codex_oauth', 'xai_oauth'].includes(preset.providerType)) return 'oauth';
  if (config.api === 'mistral-conversations' || config.provider?.type === 'kimi') return 'bearer';
  if (protocol === 'account') return /^omo/.test(preset.category || '') ? 'none' : 'oauth';
  if (preset.category === 'local') return 'none';
  if (/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|accessKeyId|secretAccessKey/.test(all)) return 'aws-sigv4';
  if (protocol === 'bedrock' && !/AWS_BEARER_TOKEN_BEDROCK/.test(all)) return 'aws-sigv4';
  if (protocol === 'gemini') return config.provider?.type === 'vertexai' ? 'oauth' : config.env?.GEMINI_API_KEY_AUTH_MECHANISM === 'bearer' ? 'bearer' : 'google-api-key';
  if (Object.keys(headers).some(key => /^x-api-key$/i.test(key))) return 'x-api-key';
  if (/ANTHROPIC_AUTH_TOKEN/.test(all)) return 'bearer';
  if (protocol === 'anthropic' && file === 'claudeDesktopProviderPresets.ts' && preset.apiKeyField !== 'ANTHROPIC_API_KEY') return 'bearer';
  if (protocol === 'anthropic' && /ANTHROPIC_API_KEY/.test(all)) return 'x-api-key';
  if (protocol === 'anthropic') return 'x-api-key';
  if (protocol === 'azure') return 'api-key';
  if (preset.providerType === 'newapi' || preset.providerType === 'custom_gateway') return 'bearer';
  const keyFields = findValues(config, ['apiKeyField']);
  if (keyFields.some(key => /API_KEY$/i.test(key))) return 'api-key';
  if (/apiKey|api_key|bearerToken|env_key|OPENAI_API_KEY/.test(all)) return 'bearer';
  return 'none';
}

function sourceRef(record) {
  const { file, exportName, index, preset } = record;
  return { file: 'src/config/' + file, export: exportName, name: preset.name, preset_id: preset.id || preset.providerKey || (index === null ? exportName : exportName + ':' + index) };
}

function templateValuesFor(preset) {
  const values = {};
  for (const [key, value] of Object.entries(preset.templateValues || {})) {
    if (!value || typeof value !== 'object') continue;
    const item = {};
    for (const field of ['label', 'placeholder', 'defaultValue']) if (typeof value[field] === 'string') item[field] = value[field];
    values[key] = item;
  }
  const config = preset.settingsConfig || {};
  const configText = JSON.stringify({ config, baseUrl: preset.baseUrl, baseURL: preset.baseURL, endpointCandidates: preset.endpointCandidates, configToml: preset.config });
  for (const [, variable] of configText.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    if (!values[variable]) values[variable] = { label: variable.replaceAll('_', ' ') };
  }
  const aliases = { YOUR_ACCOUNT_ID: ['ACCOUNT_ID', 'Account ID'], YOUR_GATEWAY_ID: ['GATEWAY_ID', 'Gateway ID'], YOUR_RESOURCE_NAME: ['AZURE_RESOURCE_NAME', 'Azure Resource Name'] };
  for (const [placeholder, [key, label]] of Object.entries(aliases)) if (configText.includes(placeholder) && !values[key]) values[key] = { label, placeholder };
  return values;
}

function modelsUrlFor(preset, protocol, endpoint) {
  const explicit = preset.modelsUrl || preset.modelsURL || preset.modelListUrl || preset.models_url || '';
  if (explicit) return { url: explicit, source: 'preset' };
  if (!endpoint.value || !['openai', 'openai-responses'].includes(protocol)) return { url: '', source: '' };
  const base = endpoint.value.replace(/\/+$/, '');
  let url;
  if (endpoint.full && /\/(chat\/completions|responses|completions)$/.test(base)) url = base.replace(/\/(?:chat\/completions|responses|completions)$/, '') + '/models';
  else if (endpoint.full) return { url: '', source: '' };
  else if (/\/v\d+$/.test(base)) url = base + '/models';
  else url = base + '/v1/models';
  return { url, source: 'protocol-default' };
}

function compactReferenceConfig(config, parsed, protocol) {
  const cleanConfig = clean(config || {});
  let parsedProvider;
  if (parsed) {
    const selectedName = parsed.model_provider;
    const provider = parsed.model_providers?.[selectedName] || Object.values(parsed.model_providers || {})[0];
    if (provider) parsedProvider = clean({ model_provider: selectedName, ...provider });
  }
  const result = {};
  for (const field of ['api', 'api_mode', 'apiFormat', 'kind', 'npm', 'providerType', 'wireApi', 'transport', 'authHeader', 'source', 'enabled', 'name', 'vendor', 'url', 'baseUrl', 'baseURL', 'base_url', 'options', 'provider', 'env', 'config']) {
    if (cleanConfig?.[field] !== undefined) result[field] = cleanConfig[field];
  }
  if (parsedProvider) result.codex_provider = parsedProvider;
  if (!Object.keys(result).length) return undefined;
  return { protocol, config: result };
}

function extractRecords() {
  const configDir = path.join(referenceRoot, 'src/config');
  const files = fs.readdirSync(configDir).filter(file => file.endsWith('ProviderPresets.ts')).sort();
  const records = [];
  for (const file of files) {
    const exports = loadTs(path.join(configDir, file));
    for (const [exportName, value] of Object.entries(exports)) {
      if (/[Pp]resets$/.test(exportName) && Array.isArray(value) && value.every(item => item && typeof item.name === 'string')) {
        if (exportName === 'mcodeOnlyPiPresets') continue;
        value.forEach((preset, index) => records.push({ file, exportName, index, preset }));
      } else if (/[Pp]reset$/.test(exportName) && value && typeof value === 'object' && !Array.isArray(value) && typeof value.name === 'string') {
        records.push({ file, exportName, index: null, preset: value });
      }
    }
  }
  return { files, records };
}

function makeEntry(record) {
  const { preset } = record;
  const config = preset.settingsConfig || {};
  const parsed = parseCodexConfig(preset);
  const endpoint = endpointFor(preset, config, parsed);
  const protocol = protocolFor(preset, config, parsed, record.file);
  const modelEndpoint = modelsUrlFor(preset, protocol, endpoint);
  const modelsUrl = modelEndpoint.url;
  const headers = collectHeaders(config, parsed);
  const authType = authFor(preset, protocol, config, headers, record.file);
  const authMode = typeof config.env?.GEMINI_API_KEY_AUTH_MECHANISM === 'string'
    ? config.env.GEMINI_API_KEY_AUTH_MECHANISM : '';
  const family = preset.family || null;
  const plan = preset.planKey || null;
  const region = preset.regionKey || null;
  const name = preset.name;
  const category = preset.category || (protocol === 'account' ? 'official' : 'third_party');
  const entryKind = /^omo/.test(category) ? 'client-plugin' : config.api === 'mistral-conversations' || config.provider?.type === 'kimi' ? 'client-adapter' : protocol === 'account' ? 'account-login' : preset.isCustomTemplate || preset.providerType === 'newapi' || preset.providerType === 'custom_gateway' ? 'template' : 'provider';
  const templateValues = templateValuesFor(preset);
  const modelIds = modelIdsFor(preset, config, parsed);
  const referenceConfig = compactReferenceConfig(config, parsed, protocol);
  const queryParams = clean(parsed?.model_providers?.[parsed?.model_provider]?.query_params || config.provider?.azure?.query_params || {});
  const idFields = { name, base_url: endpoint.value, protocol, auth_type: authType, auth_mode: authMode, headers, plan, region, models_url: modelsUrl, query_params: queryParams };
  const id = 'p-' + crypto.createHash('sha256').update(JSON.stringify(idFields)).digest('hex').slice(0, 14);
  return {
    id, ...idFields, endpoint_is_full_url: endpoint.full,
    protocol_detail: preset.apiFormat || config.api || config.api_mode || config.npm || config.kind || config.provider?.type || '',
    auth_type: authType, auth_mode: authMode, auth_fields: [...new Set([...(preset.apiKeyField ? [preset.apiKeyField] : []), ...findValues(config, ['apiKeyField']), ...Object.keys(config.env || {}).filter(isCredentialKey), ...Object.keys(config.options || {}).filter(isCredentialKey), ...Object.keys(templateValues).filter(isCredentialKey)])].sort(),
    website_url: preset.websiteUrl || '', category, family, plan, region, entry_kind: entryKind,
    provider_type: preset.providerType || '', is_official: Boolean(preset.isOfficial || category === 'official'),
    requires_oauth: Boolean(preset.requiresOAuth), is_custom_template: Boolean(preset.isCustomTemplate),
    template_values: templateValues, headers, model_ids: modelIds,
    endpoint_candidates: (preset.endpointCandidates || []).filter(value => typeof value === 'string'),
    models_url_source: modelEndpoint.source,
    query_params: queryParams,
    auth_header: typeof config.authHeader === 'boolean' ? config.authHeader : null,
    transport: config.provider?.transport || '',
    limitations: entryKind === 'client-plugin' ? ['客户端插件配置，不是独立 API 供应商。'] : entryKind === 'client-adapter' ? ['参考客户端专用协议，需要对应适配器；不能作为普通 OpenAI 接口使用。'] : entryKind === 'account-login' ? ['需要对应客户端或 OAuth 账号登录；不能用普通 API Key 替代。'] : protocol === 'bedrock' ? authType === 'aws-sigv4' ? ['模型发现使用 AWS Region 对应的 Bedrock 管理端点与 SigV4 签名；推理地址和模型列表地址不同。'] : ['Bedrock Bearer 仅用于其支持的推理接口；模型发现需要 SigV4 凭据，使用当前认证时请手动添加模型。'] : [],
    available_protocols: preset.providerType === 'newapi' || preset.providerType === 'custom_gateway' ? ['openai', 'openai-responses', 'anthropic', 'gemini'] : [protocol],
    default_apps: preset.defaultApps || {},
    sources: [sourceRef(record)], reference_configs: referenceConfig ? [referenceConfig] : [],
  };
}

function mergeRecords(records) {
  const merged = new Map();
  for (const record of records) {
    const entry = makeEntry(record);
    const key = JSON.stringify({ name: entry.name, base_url: entry.base_url, protocol: entry.protocol, auth_type: entry.auth_type, auth_mode: entry.auth_mode, headers: entry.headers, plan: entry.plan, region: entry.region, models_url: entry.models_url, query_params: entry.query_params });
    const existing = merged.get(key);
    if (!existing) { merged.set(key, entry); continue; }
    for (const field of ['website_url', 'category', 'family', 'provider_type']) {
      if (!existing[field] && entry[field]) existing[field] = entry[field];
    }
    existing.is_official ||= entry.is_official;
    existing.requires_oauth ||= entry.requires_oauth;
    existing.is_custom_template ||= entry.is_custom_template;
    existing.endpoint_is_full_url ||= entry.endpoint_is_full_url;
    existing.model_ids = [...new Set([...existing.model_ids, ...entry.model_ids])].sort();
    existing.sources.push(...entry.sources);
    existing.reference_configs.push(...entry.reference_configs);
    existing.auth_fields = [...new Set([...existing.auth_fields, ...entry.auth_fields])].sort();
    existing.endpoint_candidates = [...new Set([...existing.endpoint_candidates, ...entry.endpoint_candidates])].sort();
    for (const [name, value] of Object.entries(entry.template_values)) if (!existing.template_values[name]) existing.template_values[name] = value;
    for (const [header, value] of Object.entries(entry.headers)) if (!existing.headers[header]) existing.headers[header] = value;
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name) || String(a.region || '').localeCompare(String(b.region || '')) || String(a.plan || '').localeCompare(String(b.plan || '')) || a.protocol.localeCompare(b.protocol) || a.base_url.localeCompare(b.base_url) || a.id.localeCompare(b.id));
}

function customFieldMap() {
  return {
    source: 'src/components/universal/UniversalProviderFormModal.tsx; src/components/providers/forms/*.tsx; src/config/copilotConfig.ts; src/lib/schemas/provider.ts',
    fields: [
      { key: 'name', type: 'string', required: true, applies_to: ['all'] },
      { key: 'protocol', type: 'enum', required: true, applies_to: ['api-provider'] },
      { key: 'base_url', type: 'url', required: true, applies_to: ['api-provider'], notes: 'Several WorkBuddy and CodeBuddy presets use full chat/completions URLs; preserve endpoint_is_full_url.' },
      { key: 'endpoint_is_full_url', type: 'boolean', optional: true, applies_to: ['api-provider'] },
      { key: 'auth_type', type: 'enum', required: true, applies_to: ['api-provider'] },
      { key: 'api_key', type: 'secret', storage: 'server-only', readable: false, applies_to: ['api-provider'] },
      { key: 'api_key_field', type: 'enum', optional: true, values: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'] },
      { key: 'headers', type: 'string-map', sensitive_values: 'redact', applies_to: ['api-provider'] },
      { key: 'endpoint_candidates', type: 'url[]', optional: true },
      { key: 'query_params', type: 'string-map', optional: true },
      { key: 'models_url', type: 'url', optional: true, admin_triggered_fetch: true },
      { key: 'model_ids', type: 'string[]', optional: true, note: 'IDs only; no inferred capabilities.' },
      { key: 'website_url', type: 'url', optional: true },
      { key: 'notes', type: 'string', optional: true },
      { key: 'category', type: 'enum', optional: true },
      { key: 'family', type: 'string', optional: true },
      { key: 'plan', type: 'string', optional: true },
      { key: 'region', type: 'string', optional: true },
      { key: 'template_values', type: 'string-map', optional: true },
      { key: 'raw_config', type: 'json-or-toml', optional: true, note: 'Reference clients expose native configuration editors; credentials remain server-only.' },
      { key: 'local_proxy', type: 'object', optional: true, values: ['request_headers', 'request_body', 'response_protocol'] },
      { key: 'oauth_provider', type: 'enum', optional: true, values: ['github_copilot', 'codex_oauth', 'xai_oauth'] },
      { key: 'aws_auth', type: 'object', optional: true, values: ['region', 'access_key_id', 'secret_access_key', 'bearer_token', 'signature_v4'] },
      { key: 'azure', type: 'object', optional: true, values: ['resource_name', 'api_version', 'query_params', 'wire_api'] },
      { key: 'vertex', type: 'object', optional: true, values: ['project_id', 'location', 'credential_source'] },
      { key: 'universal_apps', type: 'boolean-map', optional: true, values: ['claude', 'codex', 'gemini'] },
      { key: 'icon', type: 'string', optional: true, note: 'Reference icon names are metadata only; UI must use project theme tokens.' },
    ],
    special_cases: ['OAuth/account-login presets contain no API-key credential.', 'AWS Bedrock includes SigV4 AK/SK, bearer API key, and client-specific signed Bedrock protocol variants.', 'Azure presets retain api-version query parameters and resource placeholders.', 'Google Gemini API-key and Vertex service-auth variants remain distinct.', 'Provider/plan/region are explicit upstream labels; an absent label is null, never inferred from model name.', 'Authentication secrets are excluded from this catalog; template values retain placeholders and field descriptions only.'],
  };
}

function main() {
  const { files, records } = extractRecords();
  const builtinPresets = [
    { name: '自定义供应商', protocol: 'openai', auth_type: 'bearer', category: 'custom', providerType: 'custom', isCustomTemplate: true },
    { name: 'Google Gemini API', protocol: 'gemini', auth_type: 'google-api-key', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', websiteUrl: 'https://ai.google.dev/gemini-api', category: 'official', isCustomTemplate: true },
    { name: 'Ollama Native', protocol: 'ollama', auth_type: 'none', baseUrl: 'http://127.0.0.1:11434', websiteUrl: 'https://ollama.com', category: 'local', isCustomTemplate: true },
  ];
  const builtinRecords = builtinPresets.map((preset, index) => ({ file: 'project-templates', exportName: 'projectTemplates', index, preset }));
  const providers = mergeRecords([...records, ...builtinRecords]);
  const inventory = files.map(file => ({ file: 'src/config/' + file, source_records: records.filter(record => record.file === file).length }));
  const custom = customFieldMap();
  const catalog = {
    version: 1,
    source: { project: 'CC Switch (Cherry-blossoms-api)', license: 'MIT', reference: 'src/config/*ProviderPresets.ts', extraction: 'TypeScript transpileModule + runtime exports; dynamic array derivations evaluated; model capability metadata and credentials omitted.', inventory },
    protocols: PROTOCOLS,
    auth_types: AUTH_TYPES,
    custom_fields: custom,
    stats: { source_files: files.length, source_records: records.length, project_templates: builtinRecords.length, merged_entries: providers.length, distinct_names: new Set(providers.map(item => item.name)).size, entries_with_models: providers.filter(item => item.model_ids.length).length, entries_with_endpoint: providers.filter(item => item.base_url).length, entries_by_protocol: Object.fromEntries(PROTOCOLS.map(protocol => [protocol, providers.filter(item => item.protocol === protocol).length])), entries_by_auth: Object.fromEntries(AUTH_TYPES.map(auth => [auth, providers.filter(item => item.auth_type === auth).length])) },
    entries: providers.map(({ reference_configs, ...entry }) => entry),
  };
  const auditFile = path.join(projectRoot, '.private/reference-provider-audit.json');
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  fs.writeFileSync(auditFile, JSON.stringify({ ...catalog, entries: providers }, null, 2) + '\n', 'utf8');
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...catalog.stats, output: path.relative(projectRoot, outputFile), bytes: fs.statSync(outputFile).size }, null, 2));
}

if (require.main === module) main();
module.exports = { extractRecords, makeEntry, mergeRecords };
