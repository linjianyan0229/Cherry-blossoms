const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  createProviderSettingsStore,
  validateCompatibleBaseUrl,
  retrieveProviderModels,
} = require('../src/provider-settings');

async function tempStore(t, fetchImpl) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-settings-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, store: createProviderSettingsStore({ filePath: path.join(directory, 'provider.json'), fetchImpl }) };
}

test('provider settings default safely and never expose API keys', async t => {
  const { directory, store } = await tempStore(t);
  assert.deepEqual(store.get(), {
    active_provider: null,
    active_model: null,
    providers: [
      { id: 'openai', base_url: 'https://api.openai.com/v1', api_key_configured: false, models: [] },
      { id: 'claude', base_url: 'https://api.anthropic.com', api_key_configured: false, models: [] },
      { id: 'compatible', base_url: '', source: 'custom', name: '', api_key_configured: false, models: [] },
    ],
  });
  const saved = store.put({ active_provider: 'openai', active_model: 'gpt-test', providers: {
    openai: { base_url: 'https://api.openai.com/v1', api_key: 'sk-secret', models: [{ id: 'gpt-test', context_window: null, thinking: null, vision: null }] },
    claude: { base_url: 'https://api.anthropic.com', models: [] },
    compatible: { source: 'newapi', name: 'My Gateway', base_url: 'https://example.com/v1', models: [] },
  } });
  assert.equal(saved.providers[0].api_key_configured, true);
  assert.equal(saved.providers[2].source, 'newapi');
  assert.equal(saved.providers[2].name, 'My Gateway');
  assert.equal(JSON.stringify(saved).includes('sk-secret'), false);
  const content = await fs.readFile(path.join(directory, 'provider.json'), 'utf8');
  assert.equal(content.includes('sk-secret'), true, 'secret remains server-side only');
  assert.equal(JSON.parse(content).providers.compatible.source, 'newapi');
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(directory, 'provider.json'))).mode & 0o777, 0o600);
  assert.equal(store.put({ active_provider: 'openai', active_model: 'gpt-test', providers: {
    openai: { base_url: 'https://api.openai.com/v1', models: [{ id: 'gpt-test' }] },
    claude: { base_url: 'https://api.anthropic.com', models: [] }, compatible: { base_url: 'https://example.com/v1', models: [] },
  } }).providers[0].api_key_configured, true);
  assert.equal(store.put({ active_provider: null, active_model: null, providers: {
    openai: { base_url: 'https://api.openai.com/v1', clear_api_key: true, models: [] },
    claude: { base_url: 'https://api.anthropic.com', models: [] }, compatible: { base_url: 'https://example.com/v1', models: [] },
  } }).providers[0].api_key_configured, false);
});

test('custom provider sources are validated and legacy saved configs migrate with safe defaults', async t => {
  const { directory, store } = await tempStore(t);
  const base = { active_provider: null, active_model: null, providers: {
    openai: { base_url: 'https://api.openai.com/v1', models: [] },
    claude: { base_url: 'https://api.anthropic.com', models: [] },
    compatible: { base_url: 'https://example.com/v1', models: [] },
  } };
  assert.throws(() => store.put({ ...base, providers: {
    ...base.providers, compatible: { ...base.providers.compatible, source: 'unknown' },
  } }), /来源或名称无效/);
  const saved = store.put({ ...base, providers: {
    ...base.providers, compatible: { ...base.providers.compatible, source: 'custom_gateway', name: 'Gateway' },
  } });
  assert.equal(saved.providers[2].source, 'custom_gateway');
  const restarted = createProviderSettingsStore({ filePath: path.join(directory, 'provider.json') });
  assert.equal(restarted.get().providers[2].name, 'Gateway');
  assert.equal(restarted.get().providers[2].source, 'custom_gateway');
});

test('provider settings validate URLs, active models and malformed persisted state', async t => {
  assert.equal(validateCompatibleBaseUrl('https://api.example.test/v1'), 'https://api.example.test/v1');
  assert.equal(validateCompatibleBaseUrl('http://192.168.1.4:8080/v1'), 'http://192.168.1.4:8080/v1');
  for (const value of ['http://example.test/v1', 'https://example.test/v1?token=secret', 'https://user:pass@example.test/v1', 'ftp://example.test', 'http://169.254.169.254/v1', 'https://0.0.0.0/v1', 'https://127.0.0.1/v1', 'https://127.0.0.1./v1', 'https://localhost/v1', 'https://localhost./v1', 'https://[::1]/v1', 'https://[::ffff:127.0.0.1]/v1', 'https://[::ffff:169.254.169.254]/v1']) {
    assert.throws(() => validateCompatibleBaseUrl(value), /无效|仅允许|不能包含|不能使用|不能通过/);
  }
  const { store } = await tempStore(t);
  assert.throws(() => store.put({ active_provider: 'openai', active_model: 'missing', providers: {
    openai: { base_url: 'https://api.openai.com/v1', models: [{ id: 'gpt-test' }] },
    claude: { base_url: 'https://api.anthropic.com', models: [] }, compatible: { base_url: 'https://example.com/v1', models: [] },
  } }), /Selected model|选择/);
});

test('model retrieval uses explicit provider headers and preserves nullable metadata', async () => {
  const calls = [];
  const result = await retrieveProviderModels({ id: 'claude', baseUrl: 'https://api.anthropic.com', apiKey: 'secret', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-test', display_name: 'Claude Test', max_input_tokens: 1000000, capabilities: { thinking: { supported: true }, image_input: { supported: true } } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  assert.deepEqual(result, [{ id: 'claude-sonnet-test', display_name: 'Claude Test', context_window: null, max_input_tokens: 1000000, max_output_tokens: null, thinking: true, vision: true, tool_call: null, audio_input: null, metadata_source: 'provider' }]);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.equal(calls[0].options.headers['x-api-key'], 'secret');
  assert.equal(calls[0].options.headers.authorization, undefined);
  const openai = await retrieveProviderModels({ id: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'secret', fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'unknown' }] }), { status: 200 }) });
  assert.deepEqual(openai, [{ id: 'unknown', display_name: 'unknown', context_window: null, max_input_tokens: null, max_output_tokens: null, thinking: null, vision: null, tool_call: null, audio_input: null, metadata_source: 'unavailable' }]);
});

function legacyPayload() {
  return { active_provider: null, active_model: null, providers: {
    openai: { base_url: 'https://api.openai.com/v1', models: [] },
    claude: { base_url: 'https://api.anthropic.com', models: [] },
    compatible: { source: 'custom', name: '', base_url: '', models: [] },
  } };
}

function configured(overrides = {}) {
  return { preset_id: 'custom', name: 'Second account', protocol: 'openai', auth_type: 'bearer',
    base_url: 'https://gateway.example.test/api/v3', models: [], ...overrides };
}

const jsonResponse = value => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });

test('version one migrates losslessly while empty unconfigured compatible slot can be saved', async t => {
  const { directory } = await tempStore(t);
  const filePath = path.join(directory, 'provider.json');
  const input = legacyPayload();
  input.providers.openai.api_key = 'migrated-secret';
  input.providers.openai.models = ['preserved-model'];
  input.active_provider = 'openai';
  input.active_model = 'preserved-model';
  await fs.writeFile(filePath, JSON.stringify({ version: 1, ...input, providers: Object.fromEntries(Object.entries(input.providers)
    .map(([id, provider]) => [id, { api_key: '', ...provider }])) }));
  const store = createProviderSettingsStore({ filePath });
  assert.equal(store.get().providers[0].api_key_configured, true);
  assert.equal(store.get().active_model, 'preserved-model');
  store.put(input);
  assert.equal(JSON.parse(await fs.readFile(filePath, 'utf8')).version, 2);
  assert.equal(createProviderSettingsStore({ filePath }).get().providers[0].api_key_configured, true);
});

test('dynamic instances preserve independent secrets, clear explicitly, delete independently and never reveal credentials', async t => {
  const { directory, store } = await tempStore(t);
  const input = legacyPayload();
  input.providers.account_a = configured({ api_key: 'account-a-secret', secrets: {
    aws_access_key_id: 'access-secret', aws_secret_access_key: 'aws-secret',
    custom_headers: '{"X-Vendor-Key":"header-secret"}',
  } });
  input.providers.account_b = configured({ api_key: 'account-b-secret' });
  const first = store.put(input);
  const dynamic = first.providers.find(item => item.id === 'account_a');
  assert.equal(dynamic.secrets_configured.custom_headers, true);
  assert.equal(dynamic.secrets_configured.aws_session_token, false);
  assert.equal(Object.hasOwn(dynamic, 'secrets'), false);
  assert.equal(Object.hasOwn(dynamic, 'api_key'), false);
  for (const value of ['account-a-secret', 'access-secret', 'aws-secret', 'header-secret']) assert.equal(JSON.stringify(first).includes(value), false);
  input.providers.account_a = configured({ secrets: { aws_access_key_id: '' }, clear_secrets: ['aws_secret_access_key'], clear_api_key: true });
  delete input.providers.account_b;
  const second = store.put(input).providers.find(item => item.id === 'account_a');
  assert.equal(second.api_key_configured, false);
  assert.equal(second.secrets_configured.aws_access_key_id, true);
  assert.equal(second.secrets_configured.aws_secret_access_key, false);
  assert.equal(second.secrets_configured.custom_headers, true);
  const restored = createProviderSettingsStore({ filePath: path.join(directory, 'provider.json') }).get();
  assert.equal(restored.providers.some(item => item.id === 'account_b'), false);
  assert.deepEqual(restored.providers.find(item => item.id === 'account_a'), second);
});

test('dynamic state rejects unsafe IDs, too many instances, unknown credentials and unsafe custom headers before writing', async t => {
  const { directory, store } = await tempStore(t);
  for (const id of ['A', '../escape', 'a'.repeat(81)]) {
    const input = legacyPayload();
    input.providers[id] = configured();
    assert.throws(() => store.put(input), /标识无效/);
  }
  const input = legacyPayload();
  for (let i = 0; i < 126; i += 1) input.providers[`custom_${i}`] = configured();
  assert.throws(() => store.put(input), /数量或实例标识/);
  for (const secrets of [{ unknown: 'secret' }, { custom_headers: '{bad}' }, { custom_headers: { Host: 'evil.test' } },
    { custom_headers: { 'Proxy-Authorization': 'secret' } }, { custom_headers: { 'X-Api-Key': 'bad\r\nheader' } }]) {
    const invalid = legacyPayload();
    invalid.providers.extra = configured({ secrets });
    assert.throws(() => store.put(invalid), /凭据字段|请求头/);
  }
  await assert.rejects(fs.stat(path.join(directory, 'provider.json')), { code: 'ENOENT' });
  assert.equal(store.get().providers.length, 3);
});

test('active provider IDs must be strings rather than values coercible to a valid ID', async t => {
  const { directory, store } = await tempStore(t);
  const input = legacyPayload();
  input.providers.openai.models = [{ id: 'selected-model' }];
  for (const active_provider of [['openai'], { toString: 'openai' }, 1, true]) {
    assert.throws(() => store.put({ ...input, active_provider, active_model: 'selected-model' }), /active provider/i);
  }
  await assert.rejects(fs.stat(path.join(directory, 'provider.json')), { code: 'ENOENT' });
  assert.equal(store.get().active_provider, null);
  const filePath = path.join(directory, 'malformed-active.json');
  await fs.writeFile(filePath, JSON.stringify({ version: 2, ...input, active_provider: ['openai'], active_model: 'selected-model',
    providers: Object.fromEntries(Object.entries(input.providers).map(([id, config]) => [id, { api_key: '', ...config }])) }));
  assert.throws(() => createProviderSettingsStore({ filePath }), /无法安全读取/);
});

test('model URLs allow harmless queries but reject cross-origin credentials and unresolved placeholders', async t => {
  let requested;
  const { store } = await tempStore(t, async (url, options) => { requested = { url, options }; return jsonResponse({ data: [{ id: 'safe-model' }] }); });
  const draft = configured({ provider: 'new_draft', api_key: 'temporary-secret', models_url: 'https://gateway.example.test/v1/models?type=chat' });
  const result = await store.fetchModels(draft);
  assert.equal(result.provider, 'new_draft');
  assert.equal(requested.url, draft.models_url);
  assert.equal(requested.options.headers.authorization, 'Bearer temporary-secret');
  assert.equal(store.get().providers.length, 3, 'fetching an unsaved instance must not persist it');
  for (const models_url of ['https://evil.example.test/models', 'https://gateway.example.test/models?api_key=secret',
    'https://gateway.example.test/models?access_token=secret', 'https://user:secret@gateway.example.test/models', 'http://gateway.example.test/models']) {
    await assert.rejects(store.fetchModels({ ...draft, models_url }), /同源|密钥|账号/);
  }
  await assert.rejects(store.fetchModels({ ...draft, base_url: 'https://{resource}.example.test', models_url: '' }), /占位/);
});

test('protocol prefixes use their exact configured path while legacy compatible keeps its v1 fallback', async t => {
  const calls = [];
  const { store } = await tempStore(t, async (url, options) => { calls.push({ url, options }); return jsonResponse({ data: [{ id: 'test' }] }); });
  await store.fetchModels({ provider: 'instance', ...configured(), api_key: 'secret' });
  assert.equal(calls[0].url, 'https://gateway.example.test/api/v3/models');
  await store.fetchModels({ provider: 'instance', ...configured({ protocol: 'openai-responses' }), api_key: 'secret' });
  assert.equal(calls[1].url, 'https://gateway.example.test/api/v3/models');
  await store.fetchModels({ provider: 'compatible', base_url: 'http://127.0.0.1:9988', api_key: 'secret' });
  assert.equal(calls[2].url, 'http://127.0.0.1:9988/v1/models');
});

test('Gemini paginates with a header key and preserves input limit separately from context', async t => {
  const calls = [];
  const { store } = await tempStore(t, async (url, options) => {
    calls.push({ url, options });
    return jsonResponse(calls.length === 1 ? { models: [{ name: 'models/gemini-test', displayName: 'Gemini Test', inputTokenLimit: 1000000 }], nextPageToken: 'next fixture' }
      : { models: [{ name: 'models/gemini-test-two', inputTokenLimit: 32000, supports_thinking: true }] });
  });
  const result = await store.fetchModels({ provider: 'gemini_fixture', ...configured({ protocol: 'gemini', auth_type: 'google-api-key', base_url: 'https://generativelanguage.example.test' }), api_key: 'google-secret' });
  assert.equal(calls[0].url, 'https://generativelanguage.example.test/v1beta/models?pageSize=100');
  assert.equal(new URL(calls[1].url).searchParams.get('pageToken'), 'next fixture');
  assert.equal(calls[0].options.headers['x-goog-api-key'], 'google-secret');
  assert.equal(calls[0].options.headers.authorization, undefined);
  assert.equal(calls[0].url.includes('google-secret'), false);
  assert.deepEqual(result.models[0], { id: 'gemini-test', display_name: 'Gemini Test', context_window: null, max_input_tokens: 1000000, max_output_tokens: null, thinking: null, vision: null, tool_call: null, audio_input: null, metadata_source: 'provider' });
  assert.equal(result.models[1].thinking, true);
});

test('Ollama permits explicit unauthenticated discovery without inventing model capabilities', async t => {
  const calls = [];
  const { store } = await tempStore(t, async (url, options) => { calls.push({ url, options }); return jsonResponse({ models: [{ name: 'local-model:latest', details: { parameter_size: '8B' } }] }); });
  const result = await store.fetchModels({ provider: 'ollama_fixture', ...configured({ protocol: 'ollama', auth_type: 'none', base_url: 'http://127.0.0.1:11434' }) });
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/tags');
  assert.equal(calls[0].options.headers.authorization, undefined);
  assert.equal(result.models[0].context_window, null);
  assert.equal(result.models[0].vision, null);
  assert.equal(result.models[0].thinking, null);
});

test('Azure and Anthropic honor explicit authentication and API version without changing endpoint prefixes', async t => {
  const calls = [];
  const { store } = await tempStore(t, async (url, options) => { calls.push({ url, options }); return jsonResponse({ data: [{ id: 'model' }] }); });
  await store.fetchModels({ provider: 'azure_fixture', ...configured({ protocol: 'azure', auth_type: 'api-key', base_url: 'https://resource.example.test/openai', api_version: '2025-01-01-preview' }), api_key: 'azure-secret' });
  assert.equal(calls[0].url, 'https://resource.example.test/openai/models?api-version=2025-01-01-preview');
  assert.equal(calls[0].options.headers['api-key'], 'azure-secret');
  await store.fetchModels({ provider: 'anthropic_fixture', ...configured({ protocol: 'anthropic', auth_type: 'bearer', base_url: 'https://gateway.example.test/anthropic/v1' }), api_key: 'anthropic-secret' });
  assert.equal(calls[1].url, 'https://gateway.example.test/anthropic/v1/models?limit=100');
  assert.equal(calls[1].options.headers.authorization, 'Bearer anthropic-secret');
  assert.equal(calls[1].options.headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[1].options.headers['x-api-key'], undefined);
});

test('Bedrock discovery signs only the official regional model endpoint and exposes explicit modalities', async t => {
  const calls = [];
  const { store } = await tempStore(t, async (url, options) => { calls.push({ url, options }); return jsonResponse({ modelSummaries: [{ modelId: 'provider.model-test', modelName: 'Model Test', inputModalities: ['TEXT', 'IMAGE'] }] }); });
  const draft = { provider: 'bedrock_fixture', ...configured({ protocol: 'bedrock', auth_type: 'aws-sigv4', base_url: 'https://bedrock-runtime.us-east-1.amazonaws.com', region: 'us-east-1',
    secrets: { aws_access_key_id: 'ACCESSFIXTURE', aws_secret_access_key: 'secret-fixture', aws_session_token: 'session-fixture' } }) };
  const result = await store.fetchModels(draft);
  assert.equal(calls[0].url, 'https://bedrock.us-east-1.amazonaws.com/foundation-models');
  assert.match(calls[0].options.headers.authorization, /^AWS4-HMAC-SHA256 Credential=ACCESSFIXTURE\/\d{8}\/us-east-1\/bedrock\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[a-f0-9]{64}$/);
  assert.equal(calls[0].options.headers['x-amz-security-token'], 'session-fixture');
  assert.match(calls[0].options.headers['x-amz-date'], /^\d{8}T\d{6}Z$/);
  assert.equal(result.models[0].vision, true);
  assert.equal(result.models[0].thinking, null);
  assert.equal(result.models[0].context_window, null);
  await assert.rejects(store.fetchModels({ ...draft, auth_type: 'bearer', api_key: 'bearer-fixture' }), /需要 AWS 签名/);
  await assert.rejects(store.fetchModels({ ...draft, models_url: 'https://bedrock-runtime.us-east-1.amazonaws.com/foundation-models' }), /官方 foundation/);
  assert.equal(calls.length, 1);
});

test('account-only presets persist their configuration but do not perform network discovery', async t => {
  let called = false;
  const { store } = await tempStore(t, async () => { called = true; return jsonResponse({}); });
  const account = configured({ protocol: 'account', auth_type: 'oauth', base_url: '' });
  const input = legacyPayload();
  input.providers.account_login = account;
  store.put(input);
  await assert.rejects(store.fetchModels({ provider: 'account_login' }), /专用账号登录/);
  assert.equal(called, false);
});

test('invalid discovery formats, repeating pagination, oversized responses and credential failures stay bounded and secret-safe', async t => {
  for (const [response, pattern] of [
    [() => jsonResponse({ wrong: [] }), /格式无效/],
    [() => new Response('temporary-secret', { status: 401 }), /拒绝/],
    [() => new Response('temporary-secret', { status: 429 }), /频繁/],
    [() => new Response(' '.repeat(2 * 1024 * 1024 + 1)), /响应过大/],
    [() => jsonResponse({ data: Array.from({ length: 2001 }, (_, i) => ({ id: `model-${i}` })) }), /数量超出/],
  ]) {
    const { store } = await tempStore(t, async () => response());
    await assert.rejects(store.fetchModels({ provider: 'fixture', ...configured(), api_key: 'temporary-secret' }), error => pattern.test(error.message) && !error.message.includes('temporary-secret'));
  }
  let count = 0;
  const { store } = await tempStore(t, async () => { count += 1; return jsonResponse({ models: [{ name: 'models/test' }], nextPageToken: 'same' }); });
  await assert.rejects(store.fetchModels({ provider: 'fixture', ...configured({ protocol: 'gemini', auth_type: 'google-api-key' }), api_key: 'secret' }), /分页无效/);
  assert.equal(count, 2);
});

test('failed dynamic writes preserve current state and configuration limits reject before persisting', async t => {
  const { directory, store } = await tempStore(t);
  const input = legacyPayload();
  input.providers.extra = configured({ api_key: 'kept-secret' });
  const prior = store.put(input);
  const excessive = legacyPayload();
  excessive.providers.openai.models = Array.from({ length: 2000 }, (_, i) => ({ id: `a-${i}` }));
  excessive.providers.claude.models = Array.from({ length: 2000 }, (_, i) => ({ id: `b-${i}` }));
  excessive.providers.extra = configured({ models: [{ id: 'too-many' }] });
  assert.throws(() => store.put(excessive), /模型总数超过/);
  const huge = legacyPayload();
  huge.providers.openai.models = Array.from({ length: 2000 }, (_, i) => ({ id: `a-${i}-` + 'x'.repeat(240), display_name: 'd'.repeat(256) }));
  assert.throws(() => store.put(huge), /总大小超过/);
  assert.deepEqual(store.get(), prior);
  const filePath = path.join(directory, 'provider.json');
  await fs.unlink(filePath);
  await fs.mkdir(filePath);
  input.providers.extra.name = 'cannot save';
  assert.throws(() => store.put(input), error => error.statusCode === 503);
  assert.deepEqual(store.get(), prior);
});

test('template metadata and catalog credential fields persist separately without leaking values', async t => {
  const calls = [];
  const { directory, store } = await tempStore(t, async (url, options) => { calls.push({ url, options }); return jsonResponse({ data: [{ id: 'metadata-test' }] }); });
  const input = legacyPayload();
  input.providers.templated = configured({ endpoint_is_full_url: true, protocol_detail: 'openai-chat-full-url',
    base_url: 'https://gateway.example.test/v1/chat/completions',
    models_url: 'https://gateway.example.test/v1/models?type=chat',
    website_url: 'https://website.example.test/register?from=client#settings',
    template_values: { ACCOUNT_ID: 'account-1', GATEWAY_ID: 'gateway-2' },
    notes: 'First line\nSecond line', additional_secrets: { apiKey: 'additional-api-secret', accessKeyId: 'extra-access-secret' } });
  const first = store.put(input);
  const publicProvider = first.providers.find(item => item.id === 'templated');
  assert.equal(publicProvider.endpoint_is_full_url, true);
  assert.equal(publicProvider.protocol_detail, 'openai-chat-full-url');
  assert.deepEqual(publicProvider.template_values, { ACCOUNT_ID: 'account-1', GATEWAY_ID: 'gateway-2' });
  assert.deepEqual(publicProvider.additional_secrets_configured, { apiKey: true, accessKeyId: true });
  assert.equal(Object.hasOwn(publicProvider, 'additional_secrets'), false);
  assert.equal(JSON.stringify(first).includes('additional-api-secret'), false);
  const restarted = createProviderSettingsStore({ filePath: path.join(directory, 'provider.json'), fetchImpl: async (url, options) => { calls.push({ url, options }); return jsonResponse({ data: [] }); } });
  assert.deepEqual(restarted.get(), first);
  await restarted.fetchModels({ provider: 'templated' });
  assert.equal(calls[0].url, 'https://gateway.example.test/v1/models?type=chat');
  assert.equal(calls[0].options.headers.authorization, 'Bearer additional-api-secret');
  await assert.rejects(restarted.fetchModels({ provider: 'templated', clear_secrets: ['apiKey'] }), /API Key/);
  input.providers.templated.additional_secrets = { apiKey: '' };
  input.providers.templated.clear_secrets = ['accessKeyId'];
  assert.deepEqual(store.put(input).providers.find(item => item.id === 'templated').additional_secrets_configured, { apiKey: true });
  const invalid = legacyPayload();
  invalid.providers.templated = configured({ template_values: { apiKey: 'must-not-be-public' } });
  assert.throws(() => store.put(invalid), /模板参数/);
  invalid.providers.templated = configured({ additional_secrets: { unrecognizedField: 'must-not-be-public' } });
  assert.throws(() => store.put(invalid), /附加供应商凭据字段/);
});

test('credential clear flags are honored on discovery and full inference endpoints require an explicit models URL', async t => {
  let calls = 0;
  const { store } = await tempStore(t, async () => { calls += 1; return jsonResponse({ data: [] }); });
  const input = legacyPayload();
  input.providers.openai.api_key = 'saved-secret';
  input.providers.extra = configured({ endpoint_is_full_url: true, base_url: 'https://gateway.example.test/v1/chat/completions', api_key: 'saved-extra' });
  store.put(input);
  await assert.rejects(store.fetchModels({ provider: 'openai', clear_api_key: true }), /API Key/);
  await assert.rejects(store.fetchModels({ provider: 'extra' }), /完整推理地址/);
  assert.equal(calls, 0);
  assert.equal(store.get().providers[0].api_key_configured, true, 'discovery must not persist cleared draft credentials');
});

test('legacy files retain prior two MiB and six thousand model read limits without silent truncation', async t => {
  const { directory } = await tempStore(t);
  const filePath = path.join(directory, 'legacy-large.json');
  const prior = { version: 1, ...legacyPayload() };
  prior.providers.compatible.base_url = 'https://legacy.example.test/v1';
  for (const [id, provider] of Object.entries(prior.providers)) {
    provider.api_key = `kept-${id}-secret`;
    provider.models = Array.from({ length: 2000 }, (_, i) => ({ id: `${id}-${i}`, display_name: 'x'.repeat(170) }));
  }
  const content = JSON.stringify(prior);
  assert.ok(Buffer.byteLength(content) > 1024 * 1024);
  assert.ok(Buffer.byteLength(content) < 2 * 1024 * 1024);
  await fs.writeFile(filePath, content);
  const store = createProviderSettingsStore({ filePath });
  assert.equal(store.get().providers.reduce((total, provider) => total + provider.models.length, 0), 6000);
  assert.ok(store.get().providers.every(provider => provider.api_key_configured));
  assert.throws(() => store.put({ active_provider: null, active_model: null, providers: Object.fromEntries(
    store.get().providers.map(({ id, base_url, models }) => [id, { base_url, models }]),
  ) }), error => error.statusCode === 400 && /模型总数|总大小/.test(error.message));
  assert.equal(await fs.readFile(filePath, 'utf8'), content, 'failed migration save must leave the original file intact');
  const v2Path = path.join(directory, 'oversized-v2.json');
  const v2 = structuredClone(prior);
  v2.version = 2;
  await fs.writeFile(v2Path, JSON.stringify(v2));
  assert.throws(() => createProviderSettingsStore({ filePath: v2Path }), /无法安全读取/);
});

test('persisted required fields fail closed in both versions rather than replacing missing secrets or addresses', async t => {
  const { directory } = await tempStore(t);
  const filePath = path.join(directory, 'broken.json');
  for (const version of [1, 2]) {
    for (const [field, replacement] of [['api_key', undefined], ['api_key', null], ['base_url', undefined], ['base_url', null], ['models', undefined], ['models', {}]]) {
      const content = { version, ...legacyPayload() };
      for (const provider of Object.values(content.providers)) provider.api_key = 'secret';
      if (replacement === undefined) delete content.providers.openai[field];
      else content.providers.openai[field] = replacement;
      await fs.writeFile(filePath, JSON.stringify(content));
      assert.throws(() => createProviderSettingsStore({ filePath }), /无法安全读取/, `${version} ${field}`);
    }
  }
  const valid = { version: 2, active_provider: null, active_model: null, providers: {
    ...Object.fromEntries(Object.entries(legacyPayload().providers).map(([id, provider]) => [id, { ...provider, api_key: '' }])),
    dynamic: { ...configured(), api_key: 'secret', secrets: {} },
  } };
  for (const field of ['protocol', 'auth_type', 'secrets']) {
    const broken = structuredClone(valid);
    delete broken.providers.dynamic[field];
    await fs.writeFile(filePath, JSON.stringify(broken));
    assert.throws(() => createProviderSettingsStore({ filePath }), /无法安全读取/, field);
  }
});

test('public state deep copies editable maps and prototype-looking own keys do not alter state', async t => {
  const { store } = await tempStore(t);
  const input = legacyPayload();
  input.providers.constructor = configured({ template_values: { constructor: 'parameter', ACCOUNT_ID: 'original' }, api_key: 'constructor-secret' });
  const saved = store.put(input);
  const row = saved.providers.find(provider => provider.id === 'constructor');
  row.template_values.ACCOUNT_ID = 'mutated';
  row.template_values.prototype = 'injected';
  row.secrets_configured.custom_headers = true;
  row.models.push({ id: 'injected' });
  const reread = store.get().providers.find(provider => provider.id === 'constructor');
  assert.deepEqual(reread.template_values, { constructor: 'parameter', ACCOUNT_ID: 'original' });
  assert.equal(reread.models.length, 0);
  assert.equal(reread.secrets_configured.custom_headers, false);
  assert.equal(Object.prototype.injected, undefined);
});

test('model discovery rejects dangerous paths and credential headers before any network request', async t => {
  let calls = 0;
  const { store } = await tempStore(t, async () => { calls += 1; return jsonResponse({ data: [] }); });
  for (const pathName of ['/v1/%252fadmin', '/v1/%255cadmin', '/v1/%252e%252e/admin', '/v1/%00admin', '/v1/%7Btoken%7D', '/v1/../admin']) {
    await assert.rejects(store.fetchModels({ provider: 'instance', ...configured({ models_url: 'https://gateway.example.test' + pathName }), api_key: 'secret' }), /路径无效/);
  }
  for (const headers of [{ Host: 'elsewhere.test' }, { Cookie: 'secret' }, { 'X-Test': 'secret\nnext' }, { 'Content-Length': '1' }]) {
    await assert.rejects(store.fetchModels({ provider: 'instance', ...configured(), api_key: 'secret', secrets: { custom_headers: headers } }), /请求头/);
  }
  assert.equal(calls, 0);
});

test('whole discovery timeout also interrupts a provider stream that ignores fetch cancellation', async t => {
  const originalTimeout = AbortSignal.timeout;
  const controller = new AbortController();
  let cancelled = false;
  AbortSignal.timeout = () => controller.signal;
  t.after(() => { AbortSignal.timeout = originalTimeout; });
  const { store } = await tempStore(t, async () => ({ ok: true, body: { getReader() { return {
    read: () => new Promise(() => {}), cancel: () => { cancelled = true; return Promise.resolve(); },
  }; } } }));
  const pending = store.fetchModels({ provider: 'instance', ...configured(), api_key: 'never-echo-this' });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort(new DOMException('sensitive provider error never-echo-this', 'TimeoutError'));
  await assert.rejects(pending, error => error.statusCode === 504 && !error.message.includes('never-echo-this'));
  assert.equal(cancelled, true);
});

test('Active provider generates bounded plain-text replies with protocol-specific authenticated requests', async t => {
  const cases = [
    { protocol: 'openai', auth_type: 'bearer', base_url: 'https://gateway.example.test/v1', api_key: 'openai-chat-secret', path: '/v1/chat/completions', response: { choices: [{ message: { content: 'OpenAI reply' } }] }, header: ['authorization', 'Bearer openai-chat-secret'] },
    { protocol: 'openai-responses', auth_type: 'bearer', base_url: 'https://gateway.example.test/v1', api_key: 'responses-secret', path: '/v1/responses', response: { output_text: 'Responses reply' }, header: ['authorization', 'Bearer responses-secret'] },
    { protocol: 'anthropic', auth_type: 'x-api-key', base_url: 'https://api.anthropic.com', api_key: 'anthropic-secret', path: '/v1/messages', response: { content: [{ type: 'text', text: 'Claude reply' }] }, header: ['x-api-key', 'anthropic-secret'] },
    { protocol: 'gemini', auth_type: 'google-api-key', base_url: 'https://generativelanguage.googleapis.com/v1beta', api_key: 'gemini-secret', path: '/v1beta/models/fixture-model:generateContent', response: { candidates: [{ content: { parts: [{ text: 'Gemini reply' }] } }] }, header: ['x-goog-api-key', 'gemini-secret'] },
    { protocol: 'ollama', auth_type: 'none', base_url: 'http://127.0.0.1:11434', path: '/api/chat', response: { message: { content: 'Ollama reply' } } },
    { protocol: 'azure', auth_type: 'api-key', api_version: '2025-04-01-preview', base_url: 'https://resource.openai.azure.com/openai', api_key: 'azure-secret', path: '/openai/deployments/fixture-model/chat/completions?api-version=2025-04-01-preview', response: { choices: [{ message: { content: 'Azure reply' } }] }, header: ['api-key', 'azure-secret'] },
    { protocol: 'bedrock', auth_type: 'aws-sigv4', region: 'us-east-1', base_url: 'https://bedrock-runtime.us-east-1.amazonaws.com', secrets: { aws_access_key_id: 'AKIDEXAMPLE', aws_secret_access_key: 'bedrock-signing-secret' }, path: '/model/fixture-model/converse', response: { output: { message: { content: [{ text: 'Bedrock reply' }] } } }, header: ['authorization', /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//] },
  ];
  for (const scenario of cases) await t.test(scenario.protocol, async t => {
    const calls = [];
    const { store } = await tempStore(t, async (url, options) => {
      calls.push({ url: new URL(url), options, body: JSON.parse(options.body) });
      return jsonResponse(scenario.response);
    });
    const input = legacyPayload();
    input.active_provider = 'assistant';
    input.active_model = 'fixture-model';
    input.providers.assistant = configured({
      protocol: scenario.protocol, auth_type: scenario.auth_type, base_url: scenario.base_url,
      api_version: scenario.api_version || '', region: scenario.region || '', api_key: scenario.api_key || '',
      secrets: scenario.secrets || {}, models: [{ id: 'fixture-model' }],
    });
    store.put(input);
    assert.deepEqual(store.replyConfigurationStatus(), { ready: true });
    const result = await store.generateReply([{ role: 'user', content: '小助手 你好' }]);
    assert.equal(result, scenario.response.output_text || scenario.response.choices?.[0]?.message?.content
      || scenario.response.content?.[0]?.text || scenario.response.candidates?.[0]?.content?.parts?.[0]?.text
      || scenario.response.message?.content || scenario.response.output?.message?.content?.[0]?.text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.pathname + calls[0].url.search, scenario.path);
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.redirect, 'error');
    assert.ok(calls[0].options.signal);
    if (scenario.header) {
      const [key, expected] = scenario.header;
      if (expected instanceof RegExp) assert.match(calls[0].options.headers[key], expected);
      else assert.equal(calls[0].options.headers[key], expected);
    }
    for (const secret of [scenario.api_key, scenario.secrets?.aws_secret_access_key].filter(Boolean)) {
      assert.equal(JSON.stringify(store.get()).includes(secret), false);
    }
    assert.equal(JSON.stringify(calls[0].body).includes('小助手 你好'), true);
  });
});

test('Reply generation rejects account authorization, absent model credentials and oversized replies without exposing provider data', async t => {
  let calls = 0;
  const { store } = await tempStore(t, async () => { calls += 1; return jsonResponse({ output_text: 'unused' }); });
  const input = legacyPayload();
  input.active_provider = 'assistant';
  input.active_model = 'fixture-model';
  input.providers.assistant = configured({ protocol: 'account', auth_type: 'oauth', base_url: '', models: [{ id: 'fixture-model' }] });
  store.put(input);
  assert.equal(store.replyConfigurationStatus().ready, false);
  await assert.rejects(store.generateReply([{ role: 'user', content: 'hello' }]), /专用账号授权/);
  assert.equal(calls, 0);
  await assert.rejects(retrieveProviderModels({ id: 'assistant', config: input.providers.assistant, fetchImpl: async () => { calls += 1; } }), /专用账号/);
  assert.equal(calls, 0);
  const invalidInput = legacyPayload();
  invalidInput.active_provider = 'assistant';
  invalidInput.active_model = 'fixture-model';
  invalidInput.providers.assistant = configured({ api_key: '', models: [{ id: 'fixture-model' }] });
  store.put(invalidInput);
  assert.equal(store.replyConfigurationStatus().ready, false);
  await assert.rejects(store.generateReply([{ role: 'user', content: 'hello' }]), /填写 API Key/);
  await assert.rejects(store.generateReply([{ role: 'user', content: 'x'.repeat(4001) }]), /长度限制/);
});

test('Reply text stays within the OneBot UTF-16 message limit and Bedrock full URLs remain exact', async t => {
  const cases = [
    { base_url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/fixture-model/converse', expectedPath: '/model/fixture-model/converse', valid: true },
    { base_url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/other-model/converse', valid: false },
  ];
  for (const scenario of cases) await t.test(scenario.base_url, async t => {
    const calls = [];
    const { store } = await tempStore(t, async (url, options) => {
      calls.push(new URL(url));
      return jsonResponse({ output: { message: { content: [{ text: '😀'.repeat(1001) }] } } });
    });
    const input = legacyPayload();
    input.active_provider = 'assistant';
    input.active_model = 'fixture-model';
    input.providers.assistant = configured({ protocol: 'bedrock', auth_type: 'aws-sigv4', region: 'us-east-1',
      base_url: scenario.base_url, endpoint_is_full_url: true,
      secrets: { aws_access_key_id: 'AKIDEXAMPLE', aws_secret_access_key: 'bedrock-signing-secret' },
      models: [{ id: 'fixture-model' }] });
    store.put(input);
    if (!scenario.valid) {
      assert.equal(store.replyConfigurationStatus().ready, false);
      await assert.rejects(store.generateReply([{ role: 'user', content: 'hello' }]), /完整推理地址/);
      assert.equal(calls.length, 0);
      return;
    }
    const reply = await store.generateReply([{ role: 'user', content: 'hello' }]);
    assert.equal(reply.length, 2000);
    assert.equal(reply, '😀'.repeat(1000));
    assert.equal(calls[0].pathname, scenario.expectedPath);
  });
});
