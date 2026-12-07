'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createProviderSettingsStore } = require('../src/provider-settings');

const catalogPath = path.join(__dirname, '..', 'shared', 'provider-catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const protocolSet = new Set(catalog.protocols);
const authSet = new Set(catalog.auth_types);

test('provider catalog has the published schema and complete source coverage', () => {
  assert.equal(catalog.version, 1);
  assert.ok(Array.isArray(catalog.entries));
  assert.equal(catalog.stats.source_files, 18);
  assert.equal(catalog.stats.source_records, 1698);
  assert.equal(catalog.stats.merged_entries, catalog.entries.length);
  assert.ok(catalog.entries.length > 500);
  assert.ok(catalog.custom_fields?.fields?.length >= 15);

  const sources = catalog.entries.flatMap(entry => entry.sources);
  const referenceSources = sources.filter(source => source.file !== 'src/config/project-templates');
  assert.equal(referenceSources.length, 1698);
  const sourceFiles = new Set(referenceSources.map(source => source.file));
  assert.equal(sourceFiles.size, 18);
  assert.ok(sourceFiles.has('src/config/universalProviderPresets.ts'));
  assert.ok(sourceFiles.has('src/config/zcodeProviderPresets.ts'));
});

test('entries have stable identity and normalized protocol/auth fields', () => {
  const ids = new Set();
  for (const entry of catalog.entries) {
    assert.match(entry.id, /^p-[0-9a-f]{14}$/);
    assert.equal(ids.has(entry.id), false, 'duplicate catalog id: ' + entry.id);
    ids.add(entry.id);
    assert.ok(protocolSet.has(entry.protocol), entry.name + ' has unknown protocol ' + entry.protocol);
    assert.ok(authSet.has(entry.auth_type), entry.name + ' has unknown auth type ' + entry.auth_type);
    assert.ok(Array.isArray(entry.model_ids));
    assert.ok(Array.isArray(entry.sources) && entry.sources.length > 0);
    assert.ok(entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers));
    assert.ok(entry.template_values && typeof entry.template_values === 'object');
  }
});

test('nested endpoints and protocol variants remain distinct', () => {
  const eightyEight = catalog.entries.filter(entry => entry.name === '88API');
  assert.ok(eightyEight.some(entry => entry.base_url === 'https://api.88api.ai' && entry.protocol === 'anthropic'));
  assert.ok(eightyEight.some(entry => entry.base_url === 'https://api.88api.ai/v1' && entry.protocol === 'openai-responses'));
  assert.ok(eightyEight.some(entry => entry.base_url === 'https://api.88api.ai' && entry.protocol === 'gemini'));
  assert.ok(catalog.entries.some(entry => entry.name === 'AWS Bedrock (AKSK)' && entry.auth_type === 'aws-sigv4'));
  assert.ok(catalog.entries.some(entry => entry.name === 'AWS Bedrock (API Key)' && entry.auth_type !== 'aws-sigv4'));
  assert.ok(catalog.entries.some(entry => entry.name === 'GitHub Copilot' && entry.auth_type === 'oauth'));
  assert.ok(catalog.entries.some(entry => entry.name === 'Custom OpenAI-Compatible' && entry.is_custom_template));
  assert.ok(catalog.entries.some(entry => entry.name === 'Ollama Native' && entry.protocol === 'ollama' && entry.auth_type === 'none'));
  assert.ok(catalog.entries.some(entry => entry.name === 'Google Gemini API' && entry.protocol === 'gemini'));
  assert.ok(catalog.entries.some(entry => entry.provider_type === 'newapi' && entry.is_custom_template === false));
});

test('catalog contains no non-empty credential material or capability claims', () => {
  const serialized = JSON.stringify(catalog);
  assert.doesNotMatch(serialized, /AKIA[0-9A-Z]{12,}/);
  assert.doesNotMatch(serialized, /sk-[A-Za-z0-9]{16,}/);
  assert.doesNotMatch(serialized, /Bearer\s+[A-Za-z0-9._-]{12,}/i);
  for (const entry of catalog.entries) {
    assert.equal(Object.keys(entry).some(key => /^(api_?key|secret|password|token)$/i.test(key)), false);
    assert.equal(Object.hasOwn(entry, 'reference_configs'), false);
    assert.equal(Object.keys(entry).some(key => /context|capabilit|reasoning|thinking|max.*tokens/i.test(key)), false);
    for (const [header, value] of Object.entries(entry.headers)) {
      assert.doesNotMatch(header, /authorization|api.?key|token|secret|password/i);
      assert.equal(typeof value, 'string');
    }
  }
});

test('special client protocols stay disabled for generic model discovery', () => {
  const adapters = catalog.entries.filter(entry => entry.entry_kind === 'client-adapter');
  assert.equal(adapters.length, 5);
  for (const entry of adapters) {
    assert.equal(entry.protocol, 'account', entry.name);
    assert.ok(['kimi', 'mistral-conversations'].includes(entry.protocol_detail), entry.name);
    assert.ok(entry.limitations.length, entry.name);
    assert.equal(entry.models_url, '');
  }
  for (const entry of catalog.entries.filter(entry => entry.entry_kind === 'client-plugin')) {
    assert.equal(entry.protocol, 'account');
    assert.equal(entry.auth_type, 'none');
    assert.ok(entry.limitations.length);
  }
  assert.ok(catalog.entries.some(entry => entry.name === 'Mistral AI' && entry.protocol === 'openai'));
  assert.ok(catalog.entries.some(entry => entry.name === 'Kimi' && entry.protocol === 'openai'));
});

test('endpoint placeholders have explicit non-secret template fields', () => {
  const aliases = { YOUR_ACCOUNT_ID: 'ACCOUNT_ID', YOUR_GATEWAY_ID: 'GATEWAY_ID', YOUR_RESOURCE_NAME: 'AZURE_RESOURCE_NAME' };
  for (const entry of catalog.entries) {
    for (const field of ['base_url', 'models_url']) {
      for (const [, key] of entry[field].matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        assert.ok(entry.template_values[key], entry.name + ' missing ' + key);
      }
      for (const [placeholder, key] of Object.entries(aliases)) {
        if (entry[field].includes(placeholder)) assert.ok(entry.template_values[key], entry.name + ' missing ' + key);
      }
    }
    assert.equal(entry.auth_fields.includes('GEMINI_API_KEY_AUTH_MECHANISM'), false, entry.name);
  }
  const bearerGemini = catalog.entries.find(entry => entry.name === 'TeamoRouter' && entry.protocol === 'gemini');
  assert.equal(bearerGemini.auth_mode, 'bearer');
  assert.equal(bearerGemini.auth_type, 'bearer');
});

test('full inference endpoints retain version and product paths in their model-list defaults', () => {
  const expected = new Map([
    ['https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', 'https://ark.cn-beijing.volces.com/api/coding/v3/models'],
    ['https://api.baiduqianfan.ai/v2/tokenplan/team/chat/completions', 'https://api.baiduqianfan.ai/v2/tokenplan/team/models'],
    ['https://api.deepinfra.com/v1/openai/chat/completions', 'https://api.deepinfra.com/v1/openai/models'],
    ['https://api.groq.com/openai/v1/chat/completions', 'https://api.groq.com/openai/v1/models'],
  ]);
  for (const [base, models] of expected) {
    const entry = catalog.entries.find(entry => entry.base_url === base);
    assert.ok(entry, base);
    assert.equal(entry.endpoint_is_full_url, true);
    assert.equal(entry.models_url, models);
    assert.equal(entry.models_url_source, 'protocol-default');
  }
  for (const entry of catalog.entries.filter(entry => entry.models_url)) {
    assert.equal(new URL(entry.models_url).origin, new URL(entry.base_url).origin, entry.name);
  }
});

const credentialTemplateFields = new Set(['apiKey', 'GEMINI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'accessKeyId', 'secretAccessKey', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_API_KEY']);
const auditValues = { ACCOUNT_ID: 'catalog-audit-account', GATEWAY_ID: 'catalog-audit-gateway', AZURE_RESOURCE_NAME: 'catalog-audit-resource', AWS_REGION: 'us-west-2' };
function fillCatalogTemplate(value) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key) => auditValues[key] || 'catalog-audit-value')
    .replaceAll('YOUR_ACCOUNT_ID', auditValues.ACCOUNT_ID).replaceAll('YOUR_GATEWAY_ID', auditValues.GATEWAY_ID)
    .replaceAll('YOUR_RESOURCE_NAME', auditValues.AZURE_RESOURCE_NAME);
}

function catalogInstance(entry) {
  const isAddressTemplate = entry.is_custom_template || ['newapi', 'custom_gateway'].includes(entry.provider_type);
  const base = fillCatalogTemplate(entry.base_url || (isAddressTemplate ? 'https://catalog-audit.invalid/v1' : ''));
  const templateValues = Object.fromEntries(Object.entries(entry.template_values)
    .filter(([key]) => !credentialTemplateFields.has(key))
    .map(([key, descriptor]) => [key, fillCatalogTemplate(descriptor.defaultValue || auditValues[key] || '')]));
  const awsRegion = /bedrock-runtime\.([a-z0-9-]+)\./.exec(base)?.[1]
    || templateValues.AWS_REGION || templateValues.region || 'us-west-2';
  return {
    preset_id: entry.id, name: entry.name, protocol: entry.protocol, auth_type: entry.auth_type,
    base_url: base, models_url: fillCatalogTemplate(entry.models_url), website_url: entry.website_url,
    endpoint_is_full_url: entry.endpoint_is_full_url, protocol_detail: entry.protocol_detail,
    template_values: templateValues, region: entry.protocol === 'bedrock' ? awsRegion : '',
    api_version: entry.query_params['api-version'] || '', api_key: 'catalog-audit-fake-key',
    models: entry.model_ids.map(id => ({ id })),
    secrets: { custom_headers: entry.headers, aws_access_key_id: 'catalog-audit-fake-access', aws_secret_access_key: 'catalog-audit-fake-secret' },
  };
}

function expectedModelsUrl(config) {
  let target = config.models_url;
  const base = config.base_url.replace(/\/+$/, '');
  if (!target) {
    if (config.protocol === 'bedrock') target = 'https://bedrock.' + config.region + '.amazonaws.com' + (config.region.startsWith('cn-') ? '.cn' : '') + '/foundation-models';
    else if (config.protocol === 'anthropic') target = base + (base.endsWith('/v1') ? '/models' : '/v1/models');
    else if (config.protocol === 'gemini') target = base + (/\/v\d+(?:beta\d*|alpha\d*)?$/.test(base) ? '/models' : '/v1beta/models');
    else if (config.protocol === 'ollama') target = base + (base.endsWith('/api') ? '/tags' : '/api/tags');
    else target = base + '/models';
  }
  const url = new URL(target);
  if (config.protocol === 'anthropic') url.searchParams.set('limit', '100');
  if (config.protocol === 'gemini') url.searchParams.set('pageSize', '100');
  if (config.protocol === 'azure') url.searchParams.set('api-version', config.api_version || '2024-10-21');
  return url.toString();
}

test('every catalog preset saves beside the legacy instances and uses the expected fake-fetch boundary', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-catalog-audit-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = [];
  let currentEntry;
  const store = createProviderSettingsStore({ filePath: path.join(directory, 'providers.json'), fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const protocol = currentEntry.protocol;
    const payload = protocol === 'gemini' ? { models: [{ name: 'models/catalog-audit-model' }] }
      : protocol === 'ollama' ? { models: [{ name: 'catalog-audit-model' }] }
        : protocol === 'bedrock' ? { modelSummaries: [{ modelId: 'catalog-audit-model' }] }
          : { data: [{ id: 'catalog-audit-model' }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  const counts = { saved: 0, fetched: 0, account: 0, oauth: 0, bedrockBearer: 0 };
  for (const entry of catalog.entries) {
    currentEntry = entry;
    const config = catalogInstance(entry);
    const saved = store.put({ active_provider: null, active_model: null, providers: {
      openai: { models: [] }, claude: { models: [] }, compatible: { source: 'custom', name: '', base_url: '', models: [] },
      [entry.id]: config,
    } });
    const selected = saved.providers.find(provider => provider.id === entry.id);
    assert.equal(saved.providers.length, 4, entry.name);
    assert.equal(selected.protocol, entry.protocol, entry.name);
    assert.equal(selected.auth_type, entry.auth_type, entry.name);
    assert.equal(selected.models.length, entry.model_ids.length, entry.name);
    assert.equal(JSON.stringify(saved).includes('catalog-audit-fake-'), false, entry.name);
    counts.saved += 1;
    const before = calls.length;
    if (entry.protocol === 'account' || entry.auth_type === 'oauth' || entry.protocol === 'bedrock' && entry.auth_type !== 'aws-sigv4') {
      await assert.rejects(store.fetchModels({ provider: entry.id }), /账号|OAuth|AWS|签名|Bearer/, entry.name);
      assert.equal(calls.length, before, entry.name + ' must not perform generic model discovery');
      if (entry.protocol === 'account') counts.account += 1;
      else if (entry.auth_type === 'oauth') counts.oauth += 1;
      else counts.bedrockBearer += 1;
      continue;
    }
    const result = await store.fetchModels({ provider: entry.id });
    assert.deepEqual(result.models.map(model => model.id), ['catalog-audit-model'], entry.name);
    const hasOllamaDetails = entry.protocol === 'ollama' && new URL(expectedModelsUrl(config)).pathname.endsWith('/api/tags');
    assert.equal(calls.length, before + (hasOllamaDetails ? 2 : 1), entry.name);
    const call = calls[before];
    assert.equal(call.url, expectedModelsUrl(config), entry.name + ' model-list path');
    assert.equal(call.options.method, 'GET');
    assert.equal(call.options.redirect, 'error');
    assert.ok(call.options.signal instanceof AbortSignal);
    if (hasOllamaDetails) {
      const detail = calls[before + 1];
      const expectedDetail = new URL(call.url);
      expectedDetail.pathname = expectedDetail.pathname.replace(/\/tags$/, '/show');
      assert.equal(detail.url, expectedDetail.toString(), entry.name + ' model-detail path');
      assert.equal(detail.options.method, 'POST');
      assert.deepEqual(JSON.parse(detail.options.body), { model: 'catalog-audit-model', verbose: false });
    }
    const headers = call.options.headers;
    if (entry.auth_type === 'aws-sigv4') assert.match(headers.authorization, /^AWS4-HMAC-SHA256 /, entry.name);
    else if (entry.auth_type === 'bearer') assert.equal(headers.authorization, 'Bearer catalog-audit-fake-key', entry.name);
    else if (entry.auth_type === 'api-key') assert.equal(headers['api-key'], 'catalog-audit-fake-key', entry.name);
    else if (entry.auth_type === 'x-api-key') assert.equal(headers['x-api-key'], 'catalog-audit-fake-key', entry.name);
    else if (entry.auth_type === 'google-api-key') assert.equal(headers['x-goog-api-key'], 'catalog-audit-fake-key', entry.name);
    else assert.equal(headers.authorization, undefined, entry.name);
    for (const [name, value] of Object.entries(entry.headers)) assert.equal(headers[name.toLowerCase()], value, entry.name);
    counts.fetched += 1;
  }
  assert.equal(counts.saved, catalog.entries.length);
  assert.equal(counts.fetched + counts.account + counts.oauth + counts.bedrockBearer, catalog.entries.length);
  t.diagnostic(JSON.stringify(counts));
});
