const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeVersion, newerVersion, fetchLatestRelease, createReleaseChecker, MAX_RELEASE_BYTES, config } = require('../src/releases');
const release = { tag_name: 'v0.0.2', draft: false, prerelease: false, published_at: '2026-11-28T00:00:00Z', body: '<script>text only</script>', html_url: 'https://untrusted.example/' };
const response = (value = release, status = 200) => new Response(JSON.stringify(value), { status });

test('Stable version comparison rejects prereleases, unsafe numbers and shell expressions', () => {
  for (const value of ['0.0.1', 'v0.0.1', '10.20.30']) assert.ok(normalizeVersion(value));
  for (const value of ['v01.0.1', '1.2', '1.2.3-beta', '1.2.3+local', '1.2.3;exit', '../0.0.2', null, 2, '9007199254740992.0.0']) assert.equal(normalizeVersion(value), null);
  assert.equal(newerVersion('0.0.10', '0.0.9'), true);
  assert.equal(newerVersion('0.1.0', '0.0.99'), true);
  for (const value of ['0.0.1', '0.0.0', 'invalid']) assert.equal(newerVersion(value, '0.0.1'), false);
});
test('Release lookup fixes GitHub address, blocks redirects and rebuilds the release URL', async () => {
  const calls = [];
  const result = await fetchLatestRelease({ fetchImpl: async (...args) => { calls.push(args); return response(); } });
  assert.equal(calls[0][0], 'https://api.github.com/repos/' + config.repository + '/releases/latest');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(result.version, '0.0.2');
  assert.equal(result.url, 'https://github.com/' + config.repository + '/releases/tag/v0.0.2');
  assert.equal(result.notes, release.body);
  assert.equal(await fetchLatestRelease({ fetchImpl: async () => response({}, 404) }), null);
});
test('Release lookup bounds body size, duration, release type and rate-limit errors', async () => {
  for (const invalid of [{ ...release, draft: true }, { ...release, prerelease: true }, { ...release, tag_name: 'latest' }]) {
    await assert.rejects(fetchLatestRelease({ fetchImpl: async () => response(invalid) }), { statusCode: 502 });
  }
  await assert.rejects(fetchLatestRelease({ fetchImpl: async () => response({}, 429) }), /受限/);
  await assert.rejects(fetchLatestRelease({ fetchImpl: async () => new Response('x'.repeat(MAX_RELEASE_BYTES + 1)) }), /过大/);
  await assert.rejects(fetchLatestRelease({ fetchImpl: () => new Promise(() => {}), timeoutMs: 10 }), { statusCode: 504 });
});
test('Concurrent version checks share one lookup, cache success and retry errors', async () => {
  let calls = 0, now = 100000;
  const checker = createReleaseChecker({ now: () => now, fetchImpl: async () => { calls++; return response(); } });
  const values = await Promise.all([checker.check(), checker.check()]);
  assert.equal(calls, 1); assert.deepEqual(values[0], values[1]);
  await checker.check(); assert.equal(calls, 1);
  now += 60001; await checker.check(); assert.equal(calls, 2);
  let failures = 0;
  const retry = createReleaseChecker({ fetchImpl: async () => { failures++; throw new Error('private detail'); } });
  await assert.rejects(retry.check(), /无法连接/); await assert.rejects(retry.check(), /无法连接/);
  assert.equal(failures, 2);
});
