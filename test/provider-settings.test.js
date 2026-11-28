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
  assert.deepEqual(result, [{ id: 'claude-sonnet-test', display_name: 'Claude Test', context_window: null, max_input_tokens: 1000000, thinking: true, vision: true, metadata_source: 'provider' }]);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.equal(calls[0].options.headers['x-api-key'], 'secret');
  assert.equal(calls[0].options.headers.authorization, undefined);
  const openai = await retrieveProviderModels({ id: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'secret', fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'unknown' }] }), { status: 200 }) });
  assert.deepEqual(openai, [{ id: 'unknown', display_name: 'unknown', context_window: null, max_input_tokens: null, thinking: null, vision: null, metadata_source: 'unavailable' }]);
});
