const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createProviderSettingsStore, retrieveProviderModels, normalizeModel } = require('../src/provider-settings');

const REFERENCE_URL = 'https://models.dev/api.json';
const json = payload => new Response(JSON.stringify(payload), { status: 200 });
const referenceModel = (overrides = {}) => ({ limit: { context: 128000, input: 120000, output: 8192 },
  modalities: { input: ['text', 'image', 'audio'] }, reasoning: true, tool_call: true, ...overrides });
const catalog = (models, api = 'https://gateway.example.test/api/v3') => ({ fixture: { api, models } });
const options = (extra = {}) => ({ provider: 'fixture', protocol: 'openai', auth_type: 'bearer',
  base_url: 'https://gateway.example.test/api/v3', api_key: 'private-provider-key', ...extra });
async function makeStore(t, fetchImpl) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'model-capabilities-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'providers.json');
  return { filePath, store: createProviderSettingsStore({ filePath, fetchImpl }) };
}
const declarations = (id, values) => ({ id, display_name: id, context_window: null, max_input_tokens: null,
  max_output_tokens: null, thinking: null, vision: null, tool_call: null, audio_input: null, metadata_source: 'unavailable', ...values });

test('Model discovery reads declared limits, modalities and reasoning across provider shapes', async () => {
  const data = [
    { id: 'router', context_length: 64000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['reasoning_effort'] },
    { id: 'nested', limit: { context: 128000, input: 120000 }, reasoning: { supported: false }, capabilities: { image_input: { supported: true } } },
    { id: 'aliases', contextWindow: 32000, maxInputTokens: 31000, supportsReasoning: true, supportsImage: false },
    { id: 'explicit-wins', vision: false, thinking: false, modalities: { input: ['image'] }, capabilities: ['vision', 'thinking'] },
    { id: 'text-only', input_modalities: ['TEXT'], supported_parameters: ['temperature'] },
    { id: 'malformed', context_length: '128000', max_input_tokens: -1, input_modalities: [], reasoning: 'yes', capabilities: ['text', 1] },
    { id: 'gpt-vision-thinking-128k', architecture: { input_modalities: 'text+image' } },
  ];
  const models = await retrieveProviderModels({ id: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'test', fetchImpl: async () => json({ data }) });
  assert.deepEqual(models, [
    declarations('router', { context_window: 64000, thinking: true, vision: true, audio_input: false, metadata_source: 'provider' }),
    declarations('nested', { context_window: 128000, max_input_tokens: 120000, thinking: false, vision: true, metadata_source: 'provider' }),
    declarations('aliases', { context_window: 32000, max_input_tokens: 31000, thinking: true, vision: false, metadata_source: 'provider' }),
    declarations('explicit-wins', { thinking: false, vision: false, audio_input: false, metadata_source: 'provider' }),
    declarations('text-only', { vision: false, audio_input: false, metadata_source: 'provider' }),
    declarations('malformed'), declarations('gpt-vision-thinking-128k'),
  ]);
});

test('Gemini preserves nested thinking declarations and keeps its input and output limits separate', async t => {
  const { store } = await makeStore(t, async () => json({ models: [{ name: 'models/exact', inputTokenLimit: 1000000, outputTokenLimit: 8192, thinking: { supported: true } }] }));
  const { models } = await store.fetchModels(options({ protocol: 'gemini', auth_type: 'google-api-key' }));
  assert.equal(models[0].thinking, true);
  assert.equal(models[0].context_window, null);
  assert.equal(models[0].max_input_tokens, 1000000);
  assert.equal(models[0].max_output_tokens, 8192);
});

test('Tool and audio declarations preserve explicit false, input direction and unknowns', async () => {
  const data = [
    { id: 'declared', limit: { output: 8192 }, tool_call: true, modalities: { input: ['text', 'audio'] } },
    { id: 'explicit-false', maxOutputTokens: 4096, tool_call: false, audio_input: false,
      capabilities: { tools: { supported: true }, audio_input: { supported: true } }, modalities: { input: ['audio'] }, supported_parameters: ['tools'] },
    { id: 'parameters', supported_parameters: ['tool_choice'], outputTokenLimit: 2048, input_modalities: ['text'] },
    { id: 'nested-tools', capabilities: { tool_call: { supported: true }, audio_input: { supported: true } }, limits: { max_output_tokens: 1024 } },
    { id: 'tools-list', capabilities: ['tools'], top_provider: { max_completion_tokens: 512 } },
    { id: 'audio-output-only', modalities: { output: ['audio'] } },
    { id: 'tool-audio-128k', tool_call: 'true', audio_input: [], max_output_tokens: '8192', max_tokens: 512 },
  ];
  const models = await retrieveProviderModels({ id: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture', fetchImpl: async () => json({ data }) });
  assert.equal(models[0].tool_call, true); assert.equal(models[0].audio_input, true);
  assert.equal(models[0].max_output_tokens, 8192); assert.equal(models[0].context_window, null); assert.equal(models[0].max_input_tokens, null);
  assert.equal(models[1].tool_call, false); assert.equal(models[1].audio_input, false); assert.equal(models[1].max_output_tokens, 4096);
  assert.equal(models[2].tool_call, true); assert.equal(models[2].audio_input, false); assert.equal(models[2].max_output_tokens, 2048);
  assert.equal(models[3].tool_call, true); assert.equal(models[3].audio_input, true); assert.equal(models[3].max_output_tokens, 1024);
  assert.equal(models[4].tool_call, true); assert.equal(models[4].audio_input, null); assert.equal(models[4].max_output_tokens, 512);
  for (const model of models.slice(5)) {
    assert.equal(model.audio_input, null); assert.equal(model.tool_call, null); assert.equal(model.max_output_tokens, null);
    assert.equal(model.metadata_source, 'unavailable');
  }
});

test('New model fields are validated at the server persistence boundary', () => {
  for (const patch of [{ max_output_tokens: 0 }, { max_output_tokens: 100000001 }, { max_output_tokens: '8192' }, { tool_call: 1 }, { audio_input: 'true' }]) {
    assert.throws(() => normalizeModel({ id: 'exact', ...patch }), /无效/);
  }
  assert.deepEqual(normalizeModel({ id: 'legacy' }), declarations('legacy'));
});

test('Reference tool, audio or output conflicts are ambiguous and never change provider confirmations', async t => {
  const payload = {
    first: { api: 'https://first.example.test/v1', models: { exact: referenceModel(), audio: referenceModel(), output: referenceModel(), partial: { tool_call: false } } },
    second: { api: 'https://second.example.test/v1', models: { exact: referenceModel({ tool_call: false }),
      audio: referenceModel({ modalities: { input: ['text', 'image'] } }), output: referenceModel({ limit: { context: 128000, input: 120000, output: 4096 } }) } },
  };
  const { store } = await makeStore(t, async url => url === REFERENCE_URL ? json(payload) : json({ data: [{ id: 'exact' }, { id: 'partial', tool_call: true }, { id: 'audio' }, { id: 'output' }] }));
  const { models } = await store.fetchModels(options({ include_reference: true }));
  assert.equal(models[0].reference, undefined);
  assert.equal(models[1].tool_call, true); assert.equal(models[1].audio_input, null);
  assert.equal(models[1].reference.tool_call, false); assert.equal(models[1].reference.audio_input, null);
  assert.equal(models[1].reference.max_output_tokens, null);
  assert.equal(models[2].reference, undefined); assert.equal(models[3].reference, undefined);
});

test('Ollama still fetches tool details when earlier capability fields are complete', async t => {
  let details = 0;
  const { store } = await makeStore(t, async (_url, request) => {
    if (request.method === 'GET') return json({ models: [{ name: 'complete:latest', context_window: 8192, thinking: false, vision: false }] });
    details++; return json({ capabilities: ['completion', 'tools'] });
  });
  const { models } = await store.fetchModels(options({ protocol: 'ollama', auth_type: 'none', base_url: 'http://127.0.0.1:11434' }));
  assert.equal(details, 1); assert.equal(models[0].tool_call, true); assert.equal(models[0].context_window, 8192);
});

test('Ollama obtains bounded native details without inference and retains list confirmations', async t => {
  const calls = [];
  const { store } = await makeStore(t, async (url, request) => {
    calls.push({ url, request });
    if (request.method === 'GET') return json({ models: [{ name: 'local:latest', vision: false }, { name: 'text:latest' }] });
    return json({ capabilities: JSON.parse(request.body).model === 'local:latest' ? ['completion', 'vision', 'thinking', 'tools'] : ['completion'],
      model_info: { 'general.architecture': 'llama', 'llama.context_length': 131072 },
      parameters: 'num_ctx 2048', template: 'unused' });
  });
  const { models } = await store.fetchModels(options({ protocol: 'ollama', base_url: 'http://127.0.0.1:11434/proxy', auth_type: 'bearer' }));
  assert.deepEqual(models[0], declarations('local:latest', { context_window: 131072, thinking: true, vision: false, tool_call: true, metadata_source: 'provider' }));
  assert.deepEqual(models[1], declarations('text:latest', { context_window: 131072, thinking: false, vision: false, metadata_source: 'provider' }));
  assert.equal(calls.length, 3);
  for (const { url, request } of calls.slice(1)) {
    assert.equal(url, 'http://127.0.0.1:11434/proxy/api/show');
    assert.deepEqual(Object.keys(JSON.parse(request.body)), ['model', 'verbose']);
    assert.equal(JSON.parse(request.body).verbose, false);
    assert.equal(request.headers.authorization, 'Bearer private-provider-key');
    assert.equal(request.redirect, 'error');
  }
});

test('Ollama details are limited to 32 models and three concurrent calls', async t => {
  let active = 0, peak = 0, details = 0;
  const { store } = await makeStore(t, async (_url, request) => {
    if (request.method === 'GET') return json({ models: Array.from({ length: 40 }, (_, i) => ({ name: 'local-' + i })) });
    details++; active++; peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--; return json({ capabilities: ['completion', 'vision'] });
  });
  const { models } = await store.fetchModels(options({ protocol: 'ollama', auth_type: 'none', base_url: 'http://127.0.0.1:11434' }));
  assert.equal(models.length, 40); assert.equal(details, 32); assert.equal(peak, 3);
  assert.equal(models[31].vision, true); assert.equal(models[32].vision, null);
});

test('Ollama detail failure or cancellation preserves fetched models with unknown fields', async () => {
  const controller = new AbortController();
  let details = 0;
  const pending = retrieveProviderModels({ id: 'fixture', config: options({ protocol: 'ollama', auth_type: 'none', base_url: 'http://127.0.0.1:11434' }),
    signal: controller.signal, fetchImpl: async (_url, request) => {
      if (request.method === 'GET') return json({ models: [{ name: 'one' }, { name: 'two' }, { name: 'three' }, { name: 'four' }] });
      details++;
      if (details === 1) throw new Error('Private detail failure');
      return new Promise(() => {});
    } });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  const models = await pending;
  assert.equal(models.length, 4);
  assert.ok(models.every(model => model.context_window === null && model.vision === null));
});

test('Reference lookup is explicitly requested, cached, credential-free and never overwrites provider declarations', async t => {
  const calls = [];
  const { store } = await makeStore(t, async (url, request) => {
    calls.push({ url, request });
    return url === REFERENCE_URL ? json(catalog({ exact: referenceModel() })) : json({ data: [{ id: 'exact', vision: false }] });
  });
  store.get();
  assert.equal(calls.length, 0);
  const plain = await store.fetchModels(options());
  assert.equal(plain.models[0].reference, undefined);
  assert.equal(calls.length, 1);
  const result = await store.fetchModels(options({ include_reference: true, secrets: { custom_headers: { 'X-Private': 'private-header' } } }));
  const model = result.models[0];
  assert.equal(model.context_window, null); assert.equal(model.thinking, null); assert.equal(model.vision, false);
  assert.deepEqual(model.reference, { source: 'models.dev', provider_id: 'fixture', model_id: 'exact', match: 'endpoint',
    context_window: 128000, max_input_tokens: 120000, max_output_tokens: 8192, thinking: true, vision: true, tool_call: true, audio_input: true });
  const refCall = calls.find(call => call.url === REFERENCE_URL);
  assert.deepEqual(refCall.request.headers, { accept: 'application/json' });
  assert.equal(refCall.request.method, 'GET'); assert.equal(refCall.request.redirect, 'error');
  assert.equal(refCall.request.body, undefined);
  assert.equal(JSON.stringify(refCall).includes('private'), false);
  await store.fetchModels(options({ include_reference: true }));
  assert.equal(calls.filter(call => call.url === REFERENCE_URL).length, 1);
  assert.match(result.metadata_note, /仅作单独标注的参考/);
});

test('Reference matching uses exact complete IDs and endpoint plans; ambiguous catalog entries remain absent', async t => {
  const payload = {
    fixture: { api: 'https://gateway.example.test/api/v3', models: { exact: referenceModel(), ambiguous: referenceModel() } },
    other: { api: 'https://gateway.example.test/other/v3', models: { exact: referenceModel({ reasoning: false }), ambiguous: referenceModel({ reasoning: false }) } },
    shared: { api: 'https://other.example.test/v1', models: { unique: referenceModel() } },
  };
  const { store } = await makeStore(t, async url => url === REFERENCE_URL ? json(payload)
    : json({ data: ['exact', 'unique', 'Exact', 'vendor/exact', 'exact:latest', 'ambiguous'].map(id => ({ id })) }));
  const first = await store.fetchModels(options({ include_reference: true }));
  assert.equal(first.models[0].reference.provider_id, 'fixture');
  assert.equal(first.models[0].reference.match, 'endpoint');
  assert.equal(first.models[1].reference.match, 'model-id');
  for (const model of first.models.slice(2, 5)) assert.equal(model.reference, undefined);
  const otherPlan = await store.fetchModels(options({ include_reference: true, base_url: 'https://gateway.example.test/other/v3' }));
  assert.equal(otherPlan.models[0].reference.provider_id, 'other');
  assert.equal(otherPlan.models[0].reference.thinking, false);
  const unknownEndpoint = await store.fetchModels(options({ include_reference: true, base_url: 'https://unknown.example.test/v1' }));
  assert.equal(unknownEndpoint.models[0].reference, undefined);
  assert.equal(unknownEndpoint.models[5].reference, undefined);
  const otherVersion = await store.fetchModels(options({ include_reference: true, base_url: 'https://gateway.example.test/api/v4' }));
  assert.equal(otherVersion.models[0].reference, undefined);
});

test('Concurrent explicit discoveries share a single catalog request', async t => {
  let catalogs = 0;
  const { store } = await makeStore(t, async url => {
    if (url !== REFERENCE_URL) return json({ data: [{ id: 'exact' }] });
    catalogs++; await new Promise(resolve => setImmediate(resolve));
    return json(catalog({ exact: referenceModel() }));
  });
  const results = await Promise.all(Array.from({ length: 5 }, () => store.fetchModels(options({ include_reference: true }))));
  assert.equal(catalogs, 1); assert.ok(results.every(result => result.models[0].reference));
});

test('Reference failures are soft, use a retry backoff and do not expose upstream errors', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let catalogs = 0;
  const { store } = await makeStore(t, url => {
    if (url !== REFERENCE_URL) return json({ data: [{ id: 'exact' }] });
    catalogs++;
    if (catalogs === 1) throw new Error('private-provider-key');
    return json(catalog({ exact: referenceModel() }));
  });
  for (let i = 0; i < 2; i++) {
    const result = await store.fetchModels(options({ include_reference: true }));
    assert.deepEqual(result.models, [declarations('exact')]);
    assert.match(result.metadata_note, /参考目录暂时不可用/);
    assert.equal(JSON.stringify(result).includes('private-provider-key'), false);
  }
  assert.equal(catalogs, 1);
  now += 60_001;
  const recovered = await store.fetchModels(options({ include_reference: true }));
  assert.equal(catalogs, 2);
  assert.equal(recovered.models[0].reference.vision, true);
});

test('Expired reference catalogs refresh only on another explicit discovery', async t => {
  let now = Date.now(), catalogs = 0;
  t.mock.method(Date, 'now', () => now);
  const { store } = await makeStore(t, async url => {
    if (url !== REFERENCE_URL) return json({ data: [{ id: 'exact' }] });
    catalogs++; return json(catalog({ exact: referenceModel({ reasoning: catalogs === 1 }) }));
  });
  assert.equal((await store.fetchModels(options({ include_reference: true }))).models[0].reference.thinking, true);
  now += 60 * 60_000 + 1;
  store.get(); await store.fetchModels(options()); assert.equal(catalogs, 1);
  assert.equal((await store.fetchModels(options({ include_reference: true }))).models[0].reference.thinking, false);
  assert.equal(catalogs, 2);
});

test('Reference catalog size, schema, HTTP failure and empty lists have bounded fallback behavior', async t => {
  let cancelled = false;
  const fixtures = [
    new Response('private-provider-key', { status: 503 }),
    json([]), json(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => ['p' + i, {}]))),
    json(catalog({ exact: { name: 'thinking-vision-128k' } })),
    { ok: true, body: { getReader: () => ({ read: async () => ({ done: false, value: { byteLength: 33 * 1024 * 1024 } }), cancel: async () => { cancelled = true; } }) } },
  ];
  for (const fixture of fixtures) {
    const { store } = await makeStore(t, async url => url === REFERENCE_URL ? fixture : json({ data: [{ id: 'exact' }] }));
    const result = await store.fetchModels(options({ include_reference: true }));
    assert.deepEqual(result.models, [declarations('exact')]);
    assert.match(result.metadata_note, /参考目录暂时不可用/);
  }
  assert.equal(cancelled, true);
  const { store } = await makeStore(t, async url => { assert.notEqual(url, REFERENCE_URL); return json({ data: [] }); });
  assert.deepEqual((await store.fetchModels(options({ include_reference: true }))).models, []);
});

test('Reference timeout cancels a stalled response while preserving the provider list', async t => {
  const referenceController = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => ms === 3000 ? referenceController.signal : timeout(ms));
  let cancelled = false;
  const { store } = await makeStore(t, async url => url !== REFERENCE_URL ? json({ data: [{ id: 'exact' }] })
    : { ok: true, body: { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => { cancelled = true; } }) } });
  const pending = store.fetchModels(options({ include_reference: true }));
  await new Promise(resolve => setImmediate(resolve)); referenceController.abort(new DOMException('private', 'TimeoutError'));
  const result = await pending;
  assert.deepEqual(result.models, [declarations('exact')]);
  assert.match(result.metadata_note, /参考目录暂时不可用/); assert.equal(cancelled, true);
});

test('Reference data is normalized, persisted, deep copied and rejects mismatched or malformed provenance', async t => {
  const { store, filePath } = await makeStore(t, async url => url === REFERENCE_URL ? json(catalog({ exact: referenceModel() })) : json({ data: [{ id: 'exact', vision: false, max_output_tokens: 4096, tool_call: false, audio_input: false }] }));
  const result = await store.fetchModels(options({ include_reference: true }));
  const model = result.models[0];
  const state = { active_provider: 'openai', active_model: 'exact', providers: {
    openai: { models: [model] }, claude: { models: [] }, compatible: { models: [], base_url: '' },
    fixture: { ...options(), models: [model] },
  } };
  delete state.providers.fixture.provider;
  store.put(state);
  const publicState = store.get();
  publicState.providers[0].models[0].reference.vision = false;
  publicState.providers.find(provider => provider.id === 'fixture').models[0].reference.vision = false;
  assert.equal(store.get().providers[0].models[0].reference.vision, true);
  assert.equal(store.get().providers.find(provider => provider.id === 'fixture').models[0].reference.vision, true);
  const restarted = createProviderSettingsStore({ filePath, fetchImpl: () => { throw Error('No implicit requests'); } });
  assert.deepEqual(restarted.get().providers[0].models[0], model);
  assert.equal(JSON.stringify(restarted.get()).includes('private-provider-key'), false);
  assert.equal(normalizeModel({ ...model, reference: { ...model.reference, secret: 'strip' } }).reference.secret, undefined);
  for (const patch of [{ source: 'untrusted' }, { provider_id: [] }, { model_id: 'other' }, { vision: 'true' },
    { max_input_tokens: -1 }, { max_output_tokens: 100000001 }, { tool_call: 'true' }, { audio_input: 1 },
    { context_window: 100000001 }, { match: 'fuzzy' }]) {
    assert.throws(() => normalizeModel({ ...model, reference: { ...model.reference, ...patch } }), /参考信息/);
  }
});

test('Invalid reference options fail before making network requests', async t => {
  let calls = 0;
  const { store } = await makeStore(t, async () => { calls++; return json({ data: [] }); });
  await assert.rejects(store.fetchModels(options({ include_reference: 'yes' })), /参考信息选项无效/);
  assert.equal(calls, 0);
});
