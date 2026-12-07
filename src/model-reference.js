// Reference specifications stay separate from the current provider's declarations.
// Match full model IDs; never infer capabilities from names, families or suffixes.
const REFERENCE_URL = 'https://models.dev/api.json';
const CACHE_MS = 60 * 60_000;
const RETRY_MS = 60_000;
const FIELDS = ['context_window', 'max_input_tokens', 'max_output_tokens', 'thinking', 'vision', 'tool_call', 'audio_input'];

function endpointKey(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    const parts = url.pathname.split('/').filter(Boolean);
    for (;;) {
      const last = parts.at(-1);
      if (last === 'completions' && parts.at(-2) === 'chat') parts.splice(-2);
      else if (['models', 'responses', 'messages'].includes(last)) parts.pop();
      else break;
    }
    return url.origin + '/' + parts.join('/');
  } catch { return ''; }
}

function createModelReferenceLookup({ fetchImpl, readJsonLimited, modelMetadata, awaitWithAbort }) {
  let cached = null;
  let expiresAt = 0;
  let pending = null;
  async function catalog() {
    if (Date.now() < expiresAt) return cached;
    if (pending) return pending;
    pending = (async () => {
      const signal = AbortSignal.timeout(3000);
      try {
        // No API keys, custom headers, provider URLs or model IDs leave the server.
        const response = await awaitWithAbort(fetchImpl(REFERENCE_URL, {
          method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal,
        }), signal);
        const payload = await readJsonLimited(response, 32 * 1024 * 1024, signal);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)
          || Object.keys(payload).length > 1000) throw new Error('Invalid reference catalog.');
        const rows = [];
        for (const [providerId, provider] of Object.entries(payload)) {
          if (!/^[a-zA-Z0-9_-]{1,128}$/.test(providerId) || !provider?.models
            || typeof provider.models !== 'object' || Array.isArray(provider.models)) continue;
          for (const [modelId, model] of Object.entries(provider.models)) {
            if (rows.length >= 100_000) throw new Error('Reference catalog is too large.');
            if (!model || typeof model !== 'object' || Array.isArray(model)
              || !/^[^\u0000-\u001f\u007f]{1,256}$/u.test(modelId)) continue;
            const metadata = modelMetadata(model);
            if (metadata.metadata_source !== 'provider') continue;
            rows.push({ providerId, modelId, endpoint: endpointKey(provider.api),
              metadata: Object.fromEntries(FIELDS.map(key => [key, metadata[key]])) });
          }
        }
        if (!rows.length) throw new Error('No reference specifications.');
        cached = new Map();
        for (const row of rows) {
          if (!cached.has(row.modelId)) cached.set(row.modelId, []);
          cached.get(row.modelId).push(row);
        }
        expiresAt = Date.now() + CACHE_MS;
      } catch {
        // Reference failures must not discard a successfully fetched provider list.
        cached = null;
        expiresAt = Date.now() + RETRY_MS;
      }
      return cached;
    })().finally(() => { pending = null; });
    return pending;
  }

  return async function attachReferences(models, baseUrl, signal) {
    if (!models.length) return { models, status: 'not-needed' };
    if (signal?.aborted) return { models, status: 'unavailable' };
    let rows;
    try { rows = await awaitWithAbort(catalog(), signal); } catch { return { models, status: 'unavailable' }; }
    if (!rows) return { models, status: 'unavailable' };
    const endpoint = endpointKey(baseUrl);
    const result = models.map(model => {
      const matches = rows.get(model.id) || [];
      const sameEndpoint = matches.filter(row => endpoint && row.endpoint === endpoint);
      const candidates = sameEndpoint.length ? sameEndpoint : matches;
      if (!candidates.length) return model;
      // Conflicting records are ambiguous; never select an arbitrary reseller.
      const first = candidates[0];
      if (candidates.some(row => FIELDS.some(key => row.metadata[key] !== first.metadata[key]))) return model;
      return { ...model, reference: { source: 'models.dev', provider_id: first.providerId, model_id: first.modelId,
        match: sameEndpoint.length ? 'endpoint' : 'model-id', ...first.metadata } };
    });
    return { models: result, status: 'available' };
  };
}

function normalizeModelReference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.source !== 'models.dev'
    || typeof value.provider_id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.provider_id)
    || typeof value.model_id !== 'string' || !/^[^\u0000-\u001f\u007f]{1,256}$/u.test(value.model_id)
    || !['endpoint', 'model-id'].includes(value.match)) throw new Error('模型参考信息无效。');
  const result = { source: 'models.dev', provider_id: value.provider_id, model_id: value.model_id, match: value.match };
  for (const key of FIELDS) {
    const field = value[key] ?? null;
    if (field !== null && (['thinking', 'vision', 'tool_call', 'audio_input'].includes(key) ? typeof field !== 'boolean'
      : !Number.isSafeInteger(field) || field <= 0 || field > 100_000_000)) throw new Error('模型参考信息无效。');
    result[key] = field;
  }
  return result;
}

module.exports = { createModelReferenceLookup, normalizeModelReference };
