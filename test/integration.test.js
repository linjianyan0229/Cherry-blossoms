const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer, request } = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { WebSocket } = require('ws');

const token = crypto.randomBytes(24).toString('hex');
const httpSecret = crypto.randomBytes(24).toString('hex');
const initialCredentials = { username: 'Cherry-blossoms-cat', password: 'Cherry-blossoms-cat' };
const administrator = { username: 'integration-administrator', password: crypto.randomBytes(24).toString('hex') };
const root = path.join(__dirname, '..');
const base = 'http://127.0.0.1:3003';

function assertNoInitialCredentials(content) {
  for (const value of new Set(Object.values(initialCredentials))) {
    assert.equal(content.includes(value), false, 'Static responses must not reveal initial administrator credentials.');
  }
}
function getRawPath(pathname) {
  // Keep encoded traversal segments intact; fetch normalizes some paths before sending them.
  return new Promise((resolve, reject) => {
    const outgoing = request({ hostname: '127.0.0.1', port: 3003, path: pathname }, response => {
      let content = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { content += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, content }));
      response.on('error', reject);
    });
    outgoing.setTimeout(3000, () => outgoing.destroy(new Error('Static path request timed out.')));
    outgoing.on('error', reject);
    outgoing.end();
  });
}
async function assertStaticBuild() {
  const homepage = await fetch(`${base}/`);
  assert.equal(homepage.status, 200, 'The built application homepage must be publicly available.');
  assert.match(homepage.headers.get('content-type') || '', /^text\/html(?:;|$)/i);
  const html = await homepage.text();
  assertNoInitialCredentials(html);
  assert.match(html, /<script\b[^>]*\btype=["']module["'][^>]*>/i, 'The homepage must load the built module entry.');

  const assets = [...new Set([...html.matchAll(/\b(?:src|href)=["'](\/assets\/[^"'<>]+\.(?:js|css))["']/gi)].map(match => match[1]))];
  assert.ok(assets.some(asset => asset.endsWith('.js')), 'The built homepage must reference a JavaScript asset.');
  assert.ok(assets.some(asset => asset.endsWith('.css')), 'The built homepage must reference a stylesheet asset.');
  for (const asset of assets) {
    const response = await fetch(`${base}${asset}`);
    assert.equal(response.status, 200, `Built asset must be available: ${asset}`);
    assert.match(response.headers.get('content-type') || '', asset.endsWith('.js')
      ? /^(?:text|application)\/javascript(?:;|$)/i
      : /^text\/css(?:;|$)/i);
    const content = await response.text();
    assert.ok(content.trim().length > 0, 'Built assets must not be empty.');
    assertNoInitialCredentials(content);
  }

  for (const pathname of ['/app.js', '/styles.css', '/assets/nonexistent-integration-asset.js']) {
    const response = await fetch(`${base}${pathname}`);
    assert.equal(response.status, 404, `Obsolete or missing assets must return 404: ${pathname}`);
    assertNoInitialCredentials(await response.text());
  }
  for (const pathname of [
    '/src/server.js', '/frontend/src/main.js', '/package.json', '/.env',
    '/assets/../../package.json', '/assets/%2e%2e/%2e%2e/package.json',
    '/assets/..%2f..%2fpackage.json', '/assets/..%5c..%5cpackage.json',
    '/assets/%00.js',
  ]) {
    const response = await getRawPath(pathname);
    assert.ok([400, 404].includes(response.status), `Private or invalid static paths must be rejected: ${pathname}`);
    assertNoInitialCredentials(response.content);
  }
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
}
async function startServer(t, environment = {}, { registerCleanup = true } = {}) {
  const directory = environment.SESSION_STORE_PATH ? null : await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-integration-session-'));
  const sessionStorePath = directory ? path.join(directory, 'sessions.json') : environment.SESSION_STORE_PATH;
  const child = spawn(process.execPath, [path.join(root, 'src', 'server.js')], {
    cwd: root,
    env: {
      ...process.env, ONEBOT_ACCESS_TOKEN: token, ONEBOT_HTTP_SECRET: httpSecret,
      ADMIN_USERNAME: '', ADMIN_PASSWORD: '', COOKIE_SECURE: 'false',
      SESSION_STORE_PATH: sessionStorePath,
      BOT_SETTINGS_PATH: path.join(path.dirname(sessionStorePath), 'bot-settings.json'), ...environment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (registerCleanup) t.after(async () => {
    await stopServer(child);
    if (directory) {
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
  await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => finish(new Error('Test server did not bind all four ports.')), 5000);
    function finish(error) {
      clearTimeout(timeout);
      child.stdout.off('data', onOutput);
      child.off('error', onError);
      child.off('exit', onExit);
      if (error) reject(error);
      else resolve();
    }
    function onOutput(chunk) {
      output += chunk.toString();
      const ports = new Set([...output.matchAll(/listening on 0\.0\.0\.0:(300[3-6])/g)].map(match => match[1]));
      if (ports.size === 4) finish();
    }
    function onError() { finish(new Error('Could not start the test server.')); }
    function onExit() { finish(new Error('Test server exited before startup; check for occupied ports.')); }
    child.stdout.on('data', onOutput);
    child.once('error', onError);
    child.once('exit', onExit);
  });
  for (const port of [3003, 3004, 3005, 3006]) {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
  }
  return child;
}
function login(credentials, cookie = '') {
  return fetch(`${base}/api/session`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(credentials),
  });
}
function sessionCookie(response, maxAge = 43200) {
  const header = response.headers.get('set-cookie');
  assert.ok(header);
  assert.ok(header.includes('HttpOnly'));
  assert.ok(header.includes('SameSite=Strict'));
  assert.ok(header.includes('Path=/'));
  assert.ok(header.includes(`Max-Age=${maxAge}`));
  const cookie = header.split(';', 1)[0];
  assert.ok(/^ob_session=[a-f0-9]{64}$/.test(cookie));
  return cookie;
}
function authorized(cookie, pathname, options = {}) {
  return fetch(`${base}${pathname}`, { ...options, headers: { cookie, ...(options.headers || {}) } });
}
function websocket(t, url, headers) {
  const client = new WebSocket(url, { headers });
  client.on('error', () => {});
  t.after(() => client.terminate());
  return client;
}
async function assertWebSocketUnauthorized(t, url, headers) {
  const client = websocket(t, url, headers);
  const [request, response] = await once(client, 'unexpected-response', { signal: AbortSignal.timeout(3000) });
  assert.equal(response.statusCode, 401);
  response.resume();
  request.destroy();
  client.terminate();
}
function waitForEvent(client, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Timed out waiting for WebSocket packet.')), timeoutMs);
    function finish(error, packet) {
      clearTimeout(timeout);
      client.off('message', onMessage);
      client.off('error', onError);
      client.off('close', onClose);
      if (error) reject(error);
      else resolve(packet);
    }
    function onMessage(raw) {
      let packet;
      try { packet = JSON.parse(raw.toString()); } catch { return; }
      if (predicate(packet)) finish(null, packet);
    }
    function onError() { finish(new Error('WebSocket failed while waiting for a packet.')); }
    function onClose() { finish(new Error('WebSocket closed while waiting for a packet.')); }
    client.on('message', onMessage);
    client.on('error', onError);
    client.on('close', onClose);
  });
}

test('Administrator login and OneBot integration', { timeout: 60000 }, async t => {
  await t.test('Initial administrator credentials, session cookies and server restart', { timeout: 15000 }, async t => {
    const firstServer = await startServer(t);
    await assertStaticBuild();
    for (const pathname of ['/api/state', '/api/events', '/api/logs', '/api/profile']) {
      assert.equal((await fetch(`${base}${pathname}`)).status, 401);
    }
    for (const pathname of ['/api/actions', '/api/demo-event']) {
      const response = await fetch(`${base}${pathname}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      assert.equal(response.status, 401);
    }
    const response = await login(initialCredentials);
    assert.equal(response.status, 200);
    const cookie = sessionCookie(response);
    assert.equal(response.headers.get('set-cookie').includes('; Secure'), false);
    assert.equal((await authorized(cookie, '/api/state')).status, 200);
    await stopServer(firstServer);
    await startServer(t);
    assert.equal((await authorized(cookie, '/api/state')).status, 401);
    const nextLogin = await login(initialCredentials);
    assert.equal(nextLogin.status, 200);
    assert.equal(sessionCookie(nextLogin) === cookie, false);
  });

  await t.test('Only remember=true saves a 30-day session across restarts, and logout revokes it durably', { timeout: 15000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-saved-login-'));
    const storePath = path.join(directory, 'sessions.json');
    const environment = { SESSION_STORE_PATH: storePath, COOKIE_SECURE: 'true' };
    let child = await startServer(t, environment);
    t.after(async () => {
      await stopServer(child);
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
      await fs.rm(directory, { recursive: true, force: true });
    });
    for (const remember of [false, 'true', 1, null]) {
      const signedIn = await login({ ...initialCredentials, remember });
      assert.equal(signedIn.status, 200);
      sessionCookie(signedIn);
    }
    const shortCookie = sessionCookie(await login(initialCredentials));
    const savedLogin = await login({ ...initialCredentials, remember: true });
    assert.equal(savedLogin.status, 200);
    assert.ok(savedLogin.headers.get('set-cookie').includes('; Secure'));
    const cookie = sessionCookie(savedLogin, 2592000);
    const content = await fs.readFile(storePath, 'utf8');
    assert.equal(content.includes(cookie.slice('ob_session='.length)), false);
    for (const value of new Set(Object.values(initialCredentials))) assert.equal(content.includes(value), false);
    const savedExpiry = JSON.parse(content).sessions[0].expiresAt;
    assert.ok(savedExpiry > Date.now() + 29 * 24 * 60 * 60 * 1000);

    await stopServer(child);
    child = await startServer(t, environment);
    assert.equal((await authorized(shortCookie, '/api/state')).status, 401);
    assert.equal((await authorized(cookie, '/api/state')).status, 200);
    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(stream.readyState, WebSocket.OPEN, 'A 30-day expiry must not overflow Node timers and immediately revoke the session.');
    const closed = once(stream, 'close', { signal: AbortSignal.timeout(3000) });
    const logout = await authorized(cookie, '/api/session', { method: 'DELETE' });
    assert.equal(logout.status, 200);
    assert.ok(logout.headers.get('set-cookie').includes('Max-Age=0'));
    assert.ok(logout.headers.get('set-cookie').includes('; Secure'));
    assert.equal((await closed)[0], 1008);
    assert.equal((await authorized(cookie, '/api/state')).status, 401);
    assert.deepEqual(JSON.parse(await fs.readFile(storePath, 'utf8')).sessions, []);
    await stopServer(child);
    child = await startServer(t, environment);
    assert.equal((await authorized(cookie, '/api/state')).status, 401);
    await assertWebSocketUnauthorized(t, 'ws://127.0.0.1:3003/stream', { cookie });
  });

  await t.test('Administrator credential changes invalidate remembered sessions across restarts', { timeout: 15000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-login-credentials-'));
    const environment = { SESSION_STORE_PATH: path.join(directory, 'sessions.json') };
    let child = await startServer(t, environment);
    t.after(async () => {
      await stopServer(child);
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
      await fs.rm(directory, { recursive: true, force: true });
    });
    const cookie = sessionCookie(await login({ ...initialCredentials, remember: true }), 2592000);
    await stopServer(child);
    child = await startServer(t, { ...environment, ADMIN_USERNAME: administrator.username, ADMIN_PASSWORD: administrator.password });
    assert.equal((await authorized(cookie, '/api/state')).status, 401);
    assert.deepEqual(JSON.parse(await fs.readFile(environment.SESSION_STORE_PATH, 'utf8')).sessions, []);
    assert.equal((await login(administrator)).status, 200);
    await stopServer(child);
    child = await startServer(t, environment);
    assert.equal((await authorized(cookie, '/api/state')).status, 401, 'Restoring former credentials must not resurrect former saved logins.');
  });

  await t.test('Custom administrator auth, OneBot transports, actions, live stream and logout', { timeout: 15000 }, async t => {
    await startServer(t, { ADMIN_USERNAME: administrator.username, ADMIN_PASSWORD: administrator.password, COOKIE_SECURE: 'true' });
    for (const credentials of [
      initialCredentials,
      { username: 'incorrect-administrator', password: administrator.password },
      { username: administrator.username, password: 'incorrect-login-value' },
      { token },
      null,
    ]) {
      const response = await login(credentials);
      assert.equal(response.status, 401);
      assert.equal(response.headers.has('set-cookie'), false);
      assert.equal((await response.json()).error, '用户名或密码错误。');
    }
    const malformed = await fetch(`${base}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
    });
    assert.equal(malformed.status, 400);
    const oversized = await fetch(`${base}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(1024 * 1024 + 1),
    });
    assert.equal(oversized.status, 413);
    const signedIn = await login(administrator);
    assert.equal(signedIn.status, 200);
    assert.ok(signedIn.headers.get('set-cookie').includes('; Secure'));
    const firstCookie = sessionCookie(signedIn);
    const secondLogin = await login(administrator, firstCookie);
    assert.equal(secondLogin.status, 200);
    const cookie = sessionCookie(secondLogin);
    assert.equal(cookie === firstCookie, false);
    assert.equal((await authorized(firstCookie, '/api/state')).status, 401);
    assert.equal((await authorized(cookie, '/api/state')).status, 200);

    assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
    const formerSecret = crypto.createHash('sha256').update(`onebot-console:${token}`).digest();
    const formerCookie = crypto.createHmac('sha256', formerSecret).update('dashboard-session-v1').digest('hex');
    assert.equal((await authorized(`ob_session=${formerCookie}`, '/api/state')).status, 401);
    await assertWebSocketUnauthorized(t, 'ws://127.0.0.1:3005/stream', { authorization: `Bearer ${token}` });
    await assertWebSocketUnauthorized(t, 'ws://127.0.0.1:3003/stream', { authorization: `Bearer ${token}` });
    await assertWebSocketUnauthorized(t, 'ws://127.0.0.1:3004/onebot/v11/ws', { cookie });
    const cookieEvent = await fetch('http://127.0.0.1:3006/onebot/v11/event', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(cookieEvent.status, 401);

    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    const connected = (await (await authorized(cookie, '/api/state')).json()).state;
    assert.equal(connected.status, 'connected');
    assert.equal(connected.self_id, '10001');
    assert.equal(connected.api_available, true);
    adapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (packet.action) adapter.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 76 }, echo: packet.echo }));
    });
    const action = await authorized(cookie, '/api/actions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'send_private_msg', params: { user_id: '20002', message: 'integration test text' } }),
    });
    assert.equal(action.status, 200);
    assert.deepEqual((await action.json()).result.data, { message_id: 76 });

    const payload = JSON.stringify({ time: 1730000000, self_id: 10001, post_type: 'meta_event', meta_event_type: 'heartbeat', status: { online: true }, interval: 5000 });
    const signature = `sha1=${crypto.createHmac('sha1', httpSecret).update(payload).digest('hex')}`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-signature': signature };
    const badSignature = await fetch('http://127.0.0.1:3006/onebot/v11/event', {
      method: 'POST', headers: { ...headers, 'x-signature': 'sha1=invalid' }, body: payload,
    });
    assert.equal(badSignature.status, 401);
    const httpEvent = await fetch('http://127.0.0.1:3006/onebot/v11/event', { method: 'POST', headers, body: payload });
    assert.equal(httpEvent.status, 200);
    assert.deepEqual((await (await authorized(cookie, '/api/events')).json()).events, [], 'Heartbeats must not appear in the event history.');
    assert.ok((await (await authorized(cookie, '/api/state')).json()).state.last_heartbeat_at);

    const legacyStream = websocket(t, 'ws://127.0.0.1:3005/stream', { cookie });
    const legacySnapshot = waitForEvent(legacyStream, packet => packet.type === 'snapshot');
    await once(legacyStream, 'open', { signal: AbortSignal.timeout(3000) });
    assert.equal((await legacySnapshot).data.state.self_id, '10001');
    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshotPromise = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    assert.equal((await snapshotPromise).data.state.self_id, '10001');
    const eventPromise = waitForEvent(stream, packet => packet.type === 'event' && packet.data.source === 'preview');
    const demo = await authorized(cookie, '/api/demo-event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(demo.status, 201);
    assert.equal((await eventPromise).data.payload.post_type, 'message');
    const logs = (await (await authorized(cookie, '/api/logs')).json()).logs;
    assert.equal(logs.some(item => item.message.startsWith('→')), false, 'Local outbound API requests are not received content.');
    const inbound = logs.find(item => item.details.action === 'send_private_msg');
    assert.ok(inbound, 'Received API responses remain visible in the log.');
    assert.equal(inbound.details.source, 'reverse-ws');
    assert.equal(inbound.details.payload.status, 'ok');
    assert.deepEqual(inbound.details.payload.data, { message_id: 76 });
    assert.equal(logs.length, 1, 'Connection, heartbeat and preview activity must not add received-content logs.');
    assert.equal(JSON.stringify(logs).includes('integration test text'), false);
    assert.equal(JSON.stringify(logs).includes(administrator.password), false);
    assert.equal(JSON.stringify(logs).includes(token), false);

    const closed = once(stream, 'close', { signal: AbortSignal.timeout(3000) });
    const legacyClosed = once(legacyStream, 'close', { signal: AbortSignal.timeout(3000) });
    const logout = await authorized(cookie, '/api/session', { method: 'DELETE' });
    assert.equal(logout.status, 200);
    assert.ok(logout.headers.get('set-cookie').includes('Max-Age=0'));
    assert.ok(logout.headers.get('set-cookie').includes('; Secure'));
    assert.equal((await closed)[0], 1008);
    assert.equal((await legacyClosed)[0], 1008);
    assert.equal((await authorized(cookie, '/api/state')).status, 401);
    await assertWebSocketUnauthorized(t, 'ws://127.0.0.1:3005/stream', { cookie });
    await assertWebSocketUnauthorized(t, 'ws://127.0.0.1:3003/stream', { cookie });
    assert.equal(adapter.readyState, WebSocket.OPEN);
    assert.equal((await fetch('http://127.0.0.1:3006/onebot/v11/event', { method: 'POST', headers, body: payload })).status, 200);
  });

  await t.test('Connection tutorial metadata excludes tokens and generation uses the active adapter address or a validated override', { timeout: 15000 }, async t => {
    await startServer(t, { ONEBOT_PUBLIC_WS_URL: '', ONEBOT_ADVERTISED_HOST: '' });
    assert.equal((await fetch(`${base}/api/connection-config`)).status, 401);
    assert.equal((await fetch(`${base}/api/connection-config`, { method: 'POST', body: '{}' })).status, 401);
    const cookie = sessionCookie(await login(initialCredentials));
    let response = await authorized(cookie, '/api/connection-config');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { url: '', source: 'manual', requires_host: true });
    assert.equal((await authorized(cookie, '/api/connection-config', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })).status, 400);
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal', host: '172.23.0.1:3004',
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    const endpoint = 'ws://172.23.0.1:3004/onebot/v11/ws';
    response = await authorized(cookie, '/api/connection-config');
    const metadata = await response.json();
    assert.deepEqual(metadata, { url: endpoint, source: 'active_connection', requires_host: false });
    assert.equal(JSON.stringify(metadata).includes(token), false);
    const generate = host => authorized(cookie, '/api/connection-config', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(host === undefined ? {} : { host }),
    });
    response = await generate();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const generated = await response.json();
    assert.equal(generated.url, endpoint);
    assert.equal(generated.token, token);
    assert.deepEqual(generated.config, { network: { websocketClients: [{
      name: 'onebot-desk', enable: true, url: endpoint, messagePostFormat: 'array', reportSelfMessage: false,
      reconnectInterval: 5000, token, debug: false, heartInterval: 30000,
    }] } });
    const custom = await generate('wss://bot.example:8443/proxy/custom-ws');
    assert.equal(custom.status, 200);
    assert.equal((await custom.json()).url, 'wss://bot.example:8443/proxy/custom-ws');
    for (const input of ['0.0.0.0', '[::]', 'ws://user:secret@host/ws', 'ws://host/ws?token=private', 'ws://host/ws#fragment', 'https://console.example', {}, 3004]) {
      const invalid = await generate(input);
      assert.equal(invalid.status, 400);
      assert.equal(JSON.stringify(await invalid.json()).includes(token), false);
    }
    assert.equal(JSON.stringify(await (await authorized(cookie, '/api/state')).json()).includes(token), false);
    assert.deepEqual((await (await authorized(cookie, '/api/logs')).json()).logs, [], 'Generating connection config must not log its access token.');
    const disconnected = once(adapter, 'close', { signal: AbortSignal.timeout(3000) });
    adapter.close();
    await disconnected;
    assert.deepEqual(await (await authorized(cookie, '/api/connection-config')).json(), { url: '', source: 'manual', requires_host: true });
  });

  await t.test('Scoped event media resolves image/video IDs on the source account without exposing arbitrary actions or private results', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    assert.equal((await fetch(`${base}/api/events/not-an-event/media?segment=0`)).status, 401);
    assert.equal((await authorized(cookie, '/api/events/not-an-event/media?segment=0')).status, 404);
    for (const query of ['', '?segment=-1', '?segment=1.5', '?segment=9007199254740992', '?segment=0&segment=1']) {
      assert.equal((await authorized(cookie, `/api/events/not-an-event/media${query}`)).status, 400);
    }

    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const source = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    await once(source, 'open', { signal: AbortSignal.timeout(3000) });
    const other = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10002', 'x-client-role': 'Universal',
    });
    await once(other, 'open', { signal: AbortSignal.timeout(3000) });
    assert.equal((await (await authorized(cookie, '/api/state')).json()).state.self_id, '10002');
    const sourceActions = [];
    const otherActions = [];
    other.on('message', raw => otherActions.push(JSON.parse(raw.toString())));
    let upstreamData = { url: 'https://cdn.example/private-media-url-secret', file: '/napcat/private/image.png', file_name: 'image.png', base64: 'private-media-base64' };
    source.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (!packet.action) return;
      sourceActions.push({ action: packet.action, params: packet.params });
      if (packet.params.file === 'disconnect-id') return source.close();
      source.send(JSON.stringify({ status: 'ok', retcode: 0, data: upstreamData, echo: packet.echo }));
    });
    let messageId = 1;
    async function receive(message, extra = {}) {
      const payload = { self_id: 10001, post_type: 'message', message_type: 'private', message_id: messageId++, message, ...extra };
      const received = waitForEvent(stream, packet => packet.type === 'event' && packet.data.payload.message_id === payload.message_id);
      source.send(JSON.stringify(payload));
      return (await received).data;
    }
    const imageEvent = await receive([
      { type: 'text', data: { text: 'fixture' } },
      { type: 'image', data: { file: 'image-id', url: 'https://cdn.example/stale' } },
    ]);
    assert.equal((await authorized(cookie, `/api/events/${imageEvent.id}/media?segment=0`)).status, 400);
    const image = await authorized(cookie, `/api/events/${imageEvent.id}/media?segment=1&file=http://arbitrary.invalid&action=get_file`);
    assert.equal(image.status, 200);
    assert.deepEqual(await image.json(), { type: 'image', url: upstreamData.url, file_name: 'image.png' });
    assert.deepEqual(sourceActions, [{ action: 'get_image', params: { file: 'image-id' } }]);
    assert.deepEqual(otherActions, [], 'The currently selected account must not receive another account media queries.');

    upstreamData = { url: 'https://cdn.example/clip.mp4', file_name: 'clip.mp4' };
    const videoEvent = await receive('prefix[CQ:video,file=video-id,thumb=https://cdn.example/poster.png]', { post_type: 'message_sent' });
    const video = await authorized(cookie, `/api/events/${videoEvent.id}/media?segment=1`);
    assert.equal(video.status, 200);
    assert.deepEqual(await video.json(), { type: 'video', url: upstreamData.url, poster: 'https://cdn.example/poster.png', file_name: 'clip.mp4' });
    assert.deepEqual(sourceActions.at(-1), { action: 'get_file', params: { file: 'video-id' } });

    const mismatched = await receive([{ type: 'image', data: { file: 'source-bound-id' } }], { self_id: 10002 });
    assert.equal((await authorized(cookie, `/api/events/${mismatched.id}/media?segment=0`)).status, 200);
    assert.deepEqual(sourceActions.at(-1), { action: 'get_image', params: { file: 'source-bound-id' } });
    assert.deepEqual(otherActions, [], 'A payload cannot redirect an action away from its authenticated source connection.');
    for (const action of ['get_image', 'get_file', 'get_video']) {
      const request = await authorized(cookie, '/api/actions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, params: { file: 'arbitrary-id' } }),
      });
      assert.equal(request.status, 400, 'Media resolution must not expand the public action allowlist.');
    }
    const logs = (await (await authorized(cookie, '/api/logs')).json()).logs;
    assert.equal(logs.some(item => ['get_image', 'get_file'].includes(item.details.action)), false);
    for (const secret of ['private-media-url-secret', '/napcat/private/image.png', 'private-media-base64']) {
      assert.equal(JSON.stringify(logs).includes(secret), false, 'Private media API results must not be rebroadcast as logs.');
    }

    upstreamData = { url: 'file:///napcat/private/video.mp4', file: '/napcat/private/video.mp4' };
    const unsafe = await authorized(cookie, `/api/events/${videoEvent.id}/media?segment=1`);
    assert.equal(unsafe.status, 502);
    assert.equal(JSON.stringify(await unsafe.json()).includes('/napcat'), false);
    const pending = await receive([{ type: 'video', data: { file: 'disconnect-id' } }]);
    assert.equal((await authorized(cookie, `/api/events/${pending.id}/media?segment=0`)).status, 503);
    assert.equal((await authorized(cookie, `/api/events/${imageEvent.id}/media?segment=1`)).status, 503);
    assert.deepEqual(otherActions, [], 'An unavailable source account must not fall back to another live account.');
  });

  await t.test('Account presence follows OneBot status independently of the connected gateway', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    const readState = async () => (await (await authorized(cookie, '/api/state')).json()).state;
    const initial = await readState();
    assert.equal(initial.account_online, null);
    assert.equal(initial.account_good, null);
    assert.equal(initial.account_status_at, null);

    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    assert.equal((await snapshot).data.state.account_online, null);

    const adapterHeaders = { authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal' };
    const connectionUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'connected');
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', adapterHeaders);
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    const connected = (await connectionUpdate).data;
    assert.equal(connected.account_online, null, 'A transport connection does not establish account presence.');
    assert.equal(connected.api_available, true);

    let actionResult = { status: 'ok', retcode: 0, data: {} };
    adapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (packet.action) adapter.send(JSON.stringify({ ...actionResult, echo: packet.echo }));
    });
    async function query(result, action = 'get_status') {
      actionResult = result;
      const response = await authorized(cookie, '/api/actions', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, params: {} }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).result.data, result.data);
      return readState();
    }
    async function heartbeat(status, { source = 'reverse-ws', selfId = 10001 } = {}) {
      const before = await readState();
      const update = waitForEvent(stream, packet => packet.type === 'state');
      const payload = JSON.stringify({
        time: Math.floor(Date.now() / 1000), self_id: selfId,
        post_type: 'meta_event', meta_event_type: 'heartbeat', status, interval: 30000,
      });
      if (source === 'http-post') {
        const signature = `sha1=${crypto.createHmac('sha1', httpSecret).update(payload).digest('hex')}`;
        const response = await fetch('http://127.0.0.1:3006/onebot/v11/event', {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-signature': signature },
          body: payload,
        });
        assert.equal(response.status, 200);
      } else {
        adapter.send(payload);
      }
      const pushed = (await update).data;
      const current = await readState();
      assert.equal(pushed.account_online, current.account_online);
      assert.equal(pushed.account_good, current.account_good);
      assert.equal(pushed.account_status_at, current.account_status_at);
      assert.equal(current.event_count, before.event_count, 'Heartbeats must not increment the displayed event count.');
      assert.equal(current.last_event_at, before.last_event_at, 'Heartbeats must not replace the most recent content event time.');
      return current;
    }

    const online = await heartbeat({ online: true, good: true });
    assert.equal(online.account_online, true);
    assert.equal(online.account_good, true);
    assert.ok(Number.isFinite(Date.parse(online.account_status_at)));
    const offline = await heartbeat({ online: false, good: true });
    assert.equal(offline.account_online, false, 'good=true must never override an explicit online=false.');
    assert.equal(offline.account_good, true);
    assert.equal(offline.status, 'connected');
    assert.equal(offline.api_available, true, 'An offline account must remain queryable over its connected API channel.');

    const unrelated = await heartbeat({ online: true, good: false }, { source: 'http-post', selfId: 99999 });
    assert.equal(unrelated.self_id, '10001');
    assert.equal(unrelated.account_online, false, 'Another account must not overwrite the selected account presence.');
    assert.equal(unrelated.account_good, true);
    assert.equal(unrelated.account_status_at, offline.account_status_at);
    const httpOnline = await heartbeat({ online: true, good: true }, { source: 'http-post' });
    assert.equal(httpOnline.account_online, true);
    const httpOffline = await heartbeat({ online: false, good: true }, { source: 'http-post' });
    assert.equal(httpOffline.account_online, false);

    const demoUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.event_count > httpOffline.event_count);
    const demo = await authorized(cookie, '/api/demo-event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(demo.status, 201);
    const afterDemo = (await demoUpdate).data;
    assert.equal(afterDemo.account_online, false);
    assert.equal(afterDemo.account_status_at, httpOffline.account_status_at);

    const queryOnlineUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.account_online === true);
    const queryOnline = await query({ status: 'ok', retcode: 0, data: { online: true, good: true } });
    assert.equal(queryOnline.account_online, true);
    assert.equal((await queryOnlineUpdate).data.account_status_at, queryOnline.account_status_at);
    const queryOfflineUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.account_online === false);
    const queryOffline = await query({ status: 'ok', retcode: 0, data: { online: false, good: true, stat: {} } });
    assert.equal(queryOffline.account_online, false);
    assert.equal((await queryOfflineUpdate).data.account_status_at, queryOffline.account_status_at);
    assert.equal(queryOffline.status, 'connected');

    for (const failedResult of [
      { status: 'failed', retcode: 100, data: { online: true, good: false } },
      { status: 'ok', retcode: 100, data: { online: true, good: false } },
    ]) {
      const afterFailure = await query(failedResult);
      assert.equal(afterFailure.account_online, false);
      assert.equal(afterFailure.account_good, true);
      assert.equal(afterFailure.account_status_at, queryOffline.account_status_at);
    }
    const loginInfo = await query({ status: 'ok', retcode: 0, data: { online: true, user_id: 10001 } }, 'get_login_info');
    assert.equal(loginInfo.account_online, false, 'Only get_status responses report account presence.');
    assert.equal(loginInfo.account_status_at, queryOffline.account_status_at);

    const unknownUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.account_online === null);
    const missingOnline = await query({ status: 'ok', retcode: 0, data: { good: true } });
    assert.equal(missingOnline.account_online, null, 'Missing online is unknown, even when good=true.');
    assert.equal(missingOnline.account_good, true);
    assert.equal((await unknownUpdate).data.account_status_at, missingOnline.account_status_at);
    const malformedOnline = await query({ status: 'ok', retcode: 0, data: { online: 'false', good: true } });
    assert.equal(malformedOnline.account_online, null, 'String values must not be coerced to online=true.');

    await heartbeat({ online: true, good: true });
    const disconnectedUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'disconnected');
    adapter.close();
    const disconnected = (await disconnectedUpdate).data;
    assert.equal(disconnected.account_online, null, 'Presence from a closed connection must not remain current.');
    assert.equal(disconnected.account_good, null);
    assert.equal(disconnected.account_status_at, null);
    assert.equal(disconnected.api_available, false);

    const reconnectedUpdate = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'connected');
    const reconnectedAdapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', adapterHeaders);
    await once(reconnectedAdapter, 'open', { signal: AbortSignal.timeout(3000) });
    const reconnected = (await reconnectedUpdate).data;
    assert.equal(reconnected.account_online, null, 'Reconnection must await fresh account status.');
    assert.equal(reconnected.account_good, null);
    assert.equal(reconnected.account_status_at, null);

    const closedAgain = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'disconnected');
    reconnectedAdapter.close();
    await closedAgain;
    for (const online of [true, false]) {
      const httpOnly = await heartbeat({ online, good: true }, { source: 'http-post' });
      assert.equal(httpOnly.status, 'disconnected', 'HTTP events do not establish a WebSocket transport.');
      assert.equal(httpOnly.account_online, online, 'Fresh HTTP-only heartbeats still report account presence.');
      assert.equal(httpOnly.self_id, '10001');
      assert.ok(Number.isFinite(Date.parse(httpOnly.account_status_at)));
      assert.equal(httpOnly.api_available, false);
    }
  });

  await t.test('Received content logs retain message payloads and exclude heartbeat and local activity', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    const readLogs = async () => (await (await authorized(cookie, '/api/logs')).json()).logs;
    const readEvents = async () => (await (await authorized(cookie, '/api/events')).json()).events;
    assert.deepEqual(await readLogs(), [], 'Startup activity is not NapCat content.');

    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const connected = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'connected');
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    await connected;
    assert.deepEqual(await readLogs(), [], 'Connection notices must not enter received-content logs.');

    const message = {
      time: 1730000000, self_id: 10001, post_type: 'message', message_type: 'private',
      user_id: 20002, message_id: 90210, raw_message: 'Received NapCat message content',
      message: [{ type: 'text', data: { text: 'Received NapCat message content' } }],
    };
    const messageLog = waitForEvent(stream, packet => packet.type === 'log' && packet.data.details.payload?.message_id === message.message_id);
    const messageState = waitForEvent(stream, packet => packet.type === 'state' && packet.data.event_count === 1);
    adapter.send(JSON.stringify(message));
    const receivedLog = (await messageLog).data;
    const afterMessage = (await messageState).data;
    assert.deepEqual(receivedLog.details.payload, message, 'The complete received message must be available in log details.');
    assert.equal(receivedLog.details.source, 'reverse-ws');
    assert.equal(receivedLog.details.self_id, message.self_id);
    assert.equal(receivedLog.details.user_id, message.user_id);
    const originalEvents = await readEvents();
    const originalLogs = await readLogs();

    const contentUpdates = [];
    const captureContent = raw => {
      const packet = JSON.parse(raw.toString());
      if (packet.type === 'event' || packet.type === 'log') contentUpdates.push(packet);
    };
    stream.on('message', captureContent);
    for (let index = 0; index < 105; index += 1) {
      const heartbeatState = waitForEvent(stream, packet => packet.type === 'state');
      adapter.send(JSON.stringify({
        time: 1730000001 + index, self_id: 10001, post_type: 'meta_event', meta_event_type: 'heartbeat',
        status: { online: index % 2 === 0, good: true }, interval: 30000,
      }));
      const current = (await heartbeatState).data;
      assert.equal(current.event_count, afterMessage.event_count);
      assert.equal(current.last_event_at, afterMessage.last_event_at);
      assert.equal(current.account_online, index % 2 === 0);
      assert.ok(current.last_heartbeat_at);
    }
    stream.off('message', captureContent);
    assert.deepEqual(contentUpdates, [], 'Heartbeats only publish state, never event or log rows.');
    assert.deepEqual(await readEvents(), originalEvents, 'A long heartbeat sequence must not evict received content.');
    assert.deepEqual(await readLogs(), originalLogs);

    const httpMessage = { ...message, message_id: 90211, raw_message: 'Received over HTTP' };
    const body = JSON.stringify(httpMessage);
    const httpLog = waitForEvent(stream, packet => packet.type === 'log' && packet.data.details.payload?.message_id === httpMessage.message_id);
    const httpResponse = await fetch('http://127.0.0.1:3006/onebot/v11/event', {
      method: 'POST', headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json',
        'x-signature': `sha1=${crypto.createHmac('sha1', httpSecret).update(body).digest('hex')}`,
      }, body,
    });
    assert.equal(httpResponse.status, 200);
    assert.equal((await httpLog).data.details.source, 'http-post');
    assert.deepEqual((await readLogs())[0].details.payload, httpMessage);

    const unrecognized = { status: 'ok', retcode: 0, data: { received: 'Unsolicited NapCat response' }, echo: 'unmatched-response' };
    const packetLog = waitForEvent(stream, packet => packet.type === 'log' && packet.data.details.payload?.echo === unrecognized.echo);
    adapter.send('{');
    adapter.send(JSON.stringify(unrecognized));
    assert.deepEqual((await packetLog).data.details.payload, unrecognized);
    const beforeLocalActivity = await readLogs();
    assert.equal(beforeLocalActivity.length, 3, 'Invalid JSON must not produce a local error row in received-content logs.');
    const demoResponse = await authorized(cookie, '/api/demo-event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(demoResponse.status, 201);
    const disconnected = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'disconnected');
    adapter.close();
    await disconnected;
    assert.deepEqual(await readLogs(), beforeLocalActivity, 'Preview events and disconnect notices must not enter received-content logs.');
  });

  await t.test('Bot profiles use the current account, share requests and clear stale identity', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    const readState = async () => (await (await authorized(cookie, '/api/state')).json()).state;
    const readProfile = () => authorized(cookie, '/api/profile');
    assert.equal((await readState()).account_profile, null);
    assert.deepEqual(await (await readProfile()).json(), { profile: null });

    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    const actions = [];
    adapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (!packet.action) return;
      actions.push(packet.action);
      if (packet.action === 'get_login_info') {
        assert.deepEqual(packet.params, {});
        adapter.send(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 10001, nickname: '机器人昵称' }, echo: packet.echo }));
      }
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    const detailsRequest = waitForEvent(adapter, packet => packet.action === 'get_stranger_info');
    const firstRequest = readProfile();
    const secondRequest = readProfile();
    const details = await detailsRequest;
    assert.deepEqual(details.params, { user_id: '10001', no_cache: true }, 'Extended details may only target the logged-in account.');
    const pushedProfile = waitForEvent(stream, packet => packet.type === 'state' && packet.data.account_profile?.level === 18);
    adapter.send(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 10001, qqLevel: 18 }, echo: details.echo }));
    const expected = {
      user_id: '10001', nickname: '机器人昵称',
      avatar_url: 'https://q.qlogo.cn/headimg_dl?dst_uin=10001&spec=640&img_type=jpg', level: 18,
    };
    for (const response of await Promise.all([firstRequest, secondRequest])) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { profile: expected });
    }
    assert.deepEqual((await pushedProfile).data.account_profile, expected);
    assert.deepEqual((await readState()).account_profile, expected);
    assert.deepEqual(await (await readProfile()).json(), { profile: expected });
    assert.deepEqual(actions, ['get_login_info', 'get_stranger_info'], 'Concurrent reads and cached reads must not repeat upstream queries.');
    const arbitraryDetails = await authorized(cookie, '/api/actions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'get_stranger_info', params: { user_id: '99999' } }),
    });
    assert.equal(arbitraryDetails.status, 400, 'Profile support must not expose arbitrary extended-profile queries.');

    const switched = waitForEvent(stream, packet => packet.type === 'state' && packet.data.self_id === '20002');
    const nextAdapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '20002', 'x-client-role': 'Universal',
    });
    let returnedUserId = 10001;
    nextAdapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      const result = packet.action === 'get_login_info'
        ? { status: 'ok', retcode: 0, data: { user_id: returnedUserId, nickname: '新机器人' } }
        : { status: 'failed', retcode: 1404, data: null };
      nextAdapter.send(JSON.stringify({ ...result, echo: packet.echo }));
    });
    await once(nextAdapter, 'open', { signal: AbortSignal.timeout(3000) });
    assert.equal((await switched).data.account_profile, null, 'Changing accounts clears the old identity immediately.');
    assert.equal((await readProfile()).status, 502, 'A different account returned by the adapter must be rejected.');
    assert.equal((await readState()).account_profile, null);
    returnedUserId = 20002;
    const fallback = (await (await readProfile()).json()).profile;
    assert.equal(fallback.user_id, '20002');
    assert.equal(fallback.nickname, '新机器人');
    assert.equal(fallback.level, null, 'Unavailable extended details must not invent a level.');
    assert.ok(fallback.avatar_url.includes('dst_uin=20002&'));

    const returned = waitForEvent(stream, packet => packet.type === 'state' && packet.data.self_id === '10001');
    nextAdapter.close();
    assert.equal((await returned).data.account_profile, null);
    const pendingDetails = waitForEvent(adapter, packet => packet.action === 'get_stranger_info');
    const interruptedRequest = readProfile();
    await pendingDetails;
    const disconnected = waitForEvent(stream, packet => packet.type === 'state' && packet.data.status === 'disconnected');
    adapter.close();
    assert.equal((await disconnected).data.account_profile, null);
    assert.deepEqual(await (await interruptedRequest).json(), { profile: null }, 'A request interrupted by disconnect must not restore stale identity.');
    assert.equal((await readState()).account_profile, null);
  });

  await t.test('Bot settings require administrator access and survive restart without weakening failed writes', { timeout: 15000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-settings-integration-'));
    const environment = { SESSION_STORE_PATH: path.join(directory, 'sessions.json') };
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    let child = await startServer(t, environment);
    for (const method of ['GET', 'PUT']) {
      const response = await fetch(`${base}/api/settings`, { method, ...(method === 'PUT' ? { body: '{}' } : {}) });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    let cookie = sessionCookie(await login(initialCredentials));
    const defaults = { trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false };
    const read = await authorized(cookie, '/api/settings');
    assert.equal(read.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await read.json(), { settings: defaults });
    const put = value => authorized(cookie, '/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    });
    for (const invalid of [{}, { ...defaults, trigger_commands: ['bad command'] }, { ...defaults, user_whitelist: [20002] }]) {
      assert.equal((await put(invalid)).status, 400);
    }
    const expected = { ...defaults, trigger_commands: ['/help'], user_whitelist: ['20002'] };
    assert.deepEqual(await (await put({ ...expected, trigger_commands: [' /help ', '', '/help'] })).json(), { settings: expected });
    await stopServer(child);
    child = await startServer(t, environment);
    cookie = sessionCookie(await login(initialCredentials));
    assert.deepEqual(await (await authorized(cookie, '/api/settings')).json(), { settings: expected });
    const filePath = path.join(directory, 'bot-settings.json');
    await fs.unlink(filePath);
    await fs.mkdir(filePath);
    assert.equal((await put(defaults)).status, 503);
    assert.deepEqual(await (await authorized(cookie, '/api/settings')).json(), { settings: expected });

    const providerDefaults = await authorized(cookie, '/api/providers');
    assert.equal(providerDefaults.status, 200);
    assert.equal(providerDefaults.headers.get('cache-control'), 'no-store');
    const providerState = await providerDefaults.json();
    assert.equal(providerState.active_provider, null);
    assert.equal(providerState.providers.length, 3);
    assert.equal(Object.hasOwn(providerState.providers[0], 'api_key'), false);
    const providerPayload = {
      active_provider: 'openai', active_model: 'integration-model', providers: {
        openai: { base_url: 'https://api.openai.com/v1', api_key: 'integration-secret', models: [{ id: 'integration-model' }] },
        claude: { base_url: 'https://api.anthropic.com', models: [] },
        compatible: { base_url: 'https://example.test/v1', models: [] },
      },
    };
    const providerPut = await authorized(cookie, '/api/providers', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(providerPayload),
    });
    assert.equal(providerPut.status, 200);
    const providerSaved = await providerPut.json();
    assert.equal(providerSaved.providers.find(provider => provider.id === 'openai').api_key_configured, true);
    assert.equal(JSON.stringify(providerSaved).includes('integration-secret'), false);
    assert.equal(JSON.stringify(await (await authorized(cookie, '/api/providers')).json()).includes('integration-secret'), false);
    await stopServer(child);
  });

  await t.test('Reply rules validate received messages against current settings before forwarding', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    const defaults = { trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false };
    const configure = async settings => assert.equal((await authorized(cookie, '/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(settings),
    })).status, 200);
    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    const forwarded = [];
    adapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (!packet.action) return;
      forwarded.push(packet);
      adapter.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: packet.echo }));
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    let messageId = 80000;
    const receive = async extra => {
      const payload = { self_id: 10001, post_type: 'message', message_type: 'private', user_id: 20002,
        message_id: ++messageId, message: '/help hello', ...extra };
      const received = waitForEvent(stream, packet => packet.type === 'event' && packet.data.payload.message_id === payload.message_id);
      adapter.send(JSON.stringify(payload));
      return (await received).data;
    };
    const send = (event, params = { user_id: '20002', message: 'reply', event_id: 'not-an-upstream-parameter' }, action = 'send_private_msg') => authorized(cookie, '/api/actions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, params, ...(event ? { event_id: event.id } : {}) }),
    });
    await configure({ ...defaults, trigger_commands: ['/help'], user_whitelist: ['20002'] });
    const event = await receive();
    assert.equal((await send()).status, 400);
    assert.equal((await send({ id: crypto.randomUUID() })).status, 403);
    assert.equal((await send(event)).status, 200);
    assert.deepEqual(forwarded[0].params, { user_id: '20002', message: 'reply' });
    assert.equal(Object.hasOwn(forwarded[0], 'event_id'), false);
    assert.equal((await send(event, { user_id: '30003', message: 'wrong target' })).status, 403);
    await configure({ ...defaults, trigger_commands: ['/changed'], user_whitelist: ['20002'] });
    assert.equal((await send(event)).status, 200, 'Group wake words must not block private replies.');
    await configure({ ...defaults, trigger_commands: ['/changed'], user_whitelist: ['20003'] });
    assert.equal((await send(event)).status, 403, 'The latest whitelist must still apply to private replies.');
    await configure({ ...defaults, trigger_commands: ['/help'], user_whitelist: ['20002'] });
    assert.equal((await send(await receive({ message: '[CQ:at,qq=10001]/help', message_segments: [{ type: 'text', data: { text: '/help' } }] }))).status, 200);
    assert.equal((await send(await receive({ post_type: 'message_sent' }))).status, 403);
    assert.equal((await send(await receive({ user_id: 10001 }))).status, 403);
    const preview = waitForEvent(stream, packet => packet.type === 'event' && packet.data.source === 'preview');
    assert.equal((await authorized(cookie, '/api/demo-event', { method: 'POST', body: '{}' })).status, 201);
    assert.equal((await send((await preview).data)).status, 403);
    assert.equal((await authorized(cookie, '/api/actions', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'get_status', params: {} }) })).status, 200, 'Read-only actions do not require a reply event.');
    await configure(defaults);
    assert.equal((await send()).status, 200, 'Clearing all rules restores the legacy send API.');
    assert.equal(forwarded.length, 5, 'Only the allowed private and read-only actions reach the adapter.');
  });

  await t.test('Group replies still require the current wake word on the received group event', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    const configure = async trigger_commands => assert.equal((await authorized(cookie, '/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trigger_commands, user_whitelist: [], group_whitelist: ['30003'], auto_reply_enabled: false }),
    })).status, 200);
    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    const forwarded = [];
    adapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (!packet.action) return;
      forwarded.push(packet);
      adapter.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: packet.echo }));
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    let messageId = 81000;
    const receive = async message => {
      const payload = { self_id: 10001, post_type: 'message', message_type: 'group', group_id: 30003,
        user_id: 20002, message_id: ++messageId, message };
      const received = waitForEvent(stream, packet => packet.type === 'event' && packet.data.payload.message_id === payload.message_id);
      adapter.send(JSON.stringify(payload));
      return (await received).data;
    };
    const send = event => authorized(cookie, '/api/actions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'send_group_msg', params: { group_id: '30003', message: 'reply' }, event_id: event.id }),
    });
    await configure(['/help']);
    assert.equal((await send(await receive('/other hello'))).status, 403);
    assert.equal((await send(await receive('/helper hello'))).status, 403);
    const matchingEvent = await receive('  /help hello');
    assert.equal((await send(matchingEvent)).status, 200);
    await configure(['/changed']);
    assert.equal((await send(matchingEvent)).status, 403, 'Changing the group wake word must take effect immediately.');
    assert.equal(forwarded.length, 1);
    assert.deepEqual(forwarded[0].params, { group_id: '30003', message: 'reply' });
  });

  await t.test('Private auto replies call only the selected local fixture and recheck current rules before sending', { timeout: 20000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-auto-reply-integration-'));
    let releaseLateReply = null;
    let lateRequestSeen;
    const lateSeen = new Promise(resolve => { lateRequestSeen = resolve; });
    const fixtureCalls = [];
    const fixture = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      fixtureCalls.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
      if (fixtureCalls.at(-1).body.messages?.some(message => message.content.includes('hold-for-rule-change'))) {
        releaseLateReply = () => {
          releaseLateReply = null;
          if (res.headersSent || res.writableEnded) return;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: 'late fixture response' } }] }));
        };
        lateRequestSeen();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '[CQ:at,qq=999] fixture plain text' } }] }));
    });
    await new Promise((resolve, reject) => {
      fixture.once('error', reject);
      fixture.listen(0, '127.0.0.1', resolve);
    });
    const fixtureBase = `http://127.0.0.1:${fixture.address().port}`;
    let child;
    const testSockets = [];
    t.after(async () => {
      if (releaseLateReply) releaseLateReply();
      for (const socket of testSockets) socket.terminate();
      fixture.closeAllConnections();
      fixture.close();
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
      await fs.rm(directory, { recursive: true, force: true });
    });
    child = await startServer(t, { SESSION_STORE_PATH: path.join(directory, 'sessions.json') }, { registerCleanup: false });
    const cookie = sessionCookie(await login(initialCredentials));
    const defaults = { trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false };
    const saveBotSettings = settings => authorized(cookie, '/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(settings),
    });
    const noProvider = await saveBotSettings({ ...defaults, auto_reply_enabled: true });
    assert.equal(noProvider.status, 400, 'Auto replies cannot be enabled without a locally configured active model.');

    const providerSecret = 'local-fixture-secret-must-not-leak';
    const providerPayload = { active_provider: 'fixture', active_model: 'fixture-model', providers: {
      openai: { base_url: 'https://api.openai.com/v1', models: [] },
      claude: { base_url: 'https://api.anthropic.com', models: [] },
      compatible: { base_url: '', models: [] },
      fixture: { preset_id: 'integration-fixture', name: 'Local test provider', protocol: 'openai', auth_type: 'bearer',
        base_url: `${fixtureBase}/v1`, api_key: providerSecret, models: [{ id: 'fixture-model' }] },
    } };
    const providerSave = await authorized(cookie, '/api/providers', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(providerPayload),
    });
    assert.equal(providerSave.status, 200);
    assert.equal(JSON.stringify(await providerSave.json()).includes(providerSecret), false);
    const botSettings = { ...defaults, auto_reply_enabled: true, trigger_commands: ['/wake'], user_whitelist: ['20002'] };
    assert.equal((await saveBotSettings(botSettings)).status, 200);

    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    testSockets.push(stream);
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const adapter = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Universal',
    });
    testSockets.push(adapter);
    const sentPackets = [];
    adapter.on('message', raw => {
      const packet = JSON.parse(raw.toString());
      if (!packet.action) return;
      sentPackets.push(packet);
      adapter.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: packet.echo }));
    });
    await once(adapter, 'open', { signal: AbortSignal.timeout(3000) });
    let messageId = 92000;
    const receive = async (overrides = {}) => {
      const payload = { self_id: '10001', post_type: 'message', message_type: 'private', user_id: '20002',
        message_id: ++messageId, message: '/wake hello', ...overrides };
      const received = waitForEvent(stream, packet => packet.type === 'event' && packet.data.payload.message_id === payload.message_id);
      adapter.send(JSON.stringify(payload));
      return (await received).data;
    };
    const waitForNoAdditionalProviderCall = async expected => {
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(fixtureCalls.length, expected);
    };
    await receive({ message: '   ' });
    await receive({ user_id: '20003' });
    await receive({ message_type: 'group', group_id: '30003' });
    await receive({ user_id: '20003', message: [{ type: 'image', data: { file: 'fixture-image' } }] });
    await receive({ self_id: '99999', message: '[CQ:record,file=fixture-voice]' });
    await receive({ post_type: 'message_sent', message: '[CQ:reply,id=1]echo' });
    await receive({ message: [{ type: 'image' }] });
    await waitForNoAdditionalProviderCall(0);

    const expectedReply = waitForEvent(adapter, packet => packet.action === 'send_private_msg' && packet.params?.user_id === '20002');
    await receive({ message: 'hello from whitelist without a wake word' });
    const sent = await expectedReply;
    assert.deepEqual(sent.params.message, [{ type: 'text', data: { text: '[CQ:at,qq=999] fixture plain text' } }],
      'Provider output is sent as one text segment; CQ syntax must not become an executable segment.');
    assert.equal(fixtureCalls.length, 1);
    assert.equal(fixtureCalls[0].path, '/v1/chat/completions');
    assert.equal(fixtureCalls[0].authorization, `Bearer ${providerSecret}`);
    assert.deepEqual(fixtureCalls[0].body.messages, [{ role: 'user', content: 'hello from whitelist without a wake word' }]);

    const mediaCases = [
      { message: [{ type: 'reply', data: { id: 'secret-quote' } }, { type: 'text', data: { text: '引用后的问题' } }],
        expected: '[引用消息，未读取被引用的内容]引用后的问题' },
      { message: [{ type: 'reply', data: { id: 'secret-quote' } }], expected: '[引用消息，未读取被引用的内容]' },
      { message: [{ type: 'image', data: { file: 'secret-file', url: 'https://example.test/secret' } }], expected: '[图片，未读取内容]' },
      { message: [{ type: 'text', data: { text: '前文' } }, { type: 'image', data: { file: 'secret-file' } },
        { type: 'text', data: { text: '后文' } }], expected: '前文[图片，未读取内容]后文' },
      { message: [{ type: 'record', data: { file: 'secret-file' } }], expected: '[语音，未转写内容]' },
      { message: [{ type: 'video', data: { file: 'secret-file' } }], expected: '[视频，未读取内容]' },
      { message: [{ type: 'file', data: { file: 'secret-file' } }], expected: '[文件，未读取内容]' },
      { message: [{ type: 'face', data: { id: '1' } }], expected: '[表情]' },
      { message: [{ type: 'forward', data: { id: 'secret-forward' } }], expected: '[合并转发，未读取内容]' },
      { message: [{ type: 'json', data: { data: '{"secret":true}' } }], expected: '[卡片，未读取内容]' },
      { message: [{ type: 'custom_media', data: { file: 'secret-file' } }], expected: '[其他消息，未读取内容]' },
      { message: '[CQ:reply,id=secret-quote][CQ:at,qq=10001]引用问题', expected: '[引用消息，未读取被引用的内容][提及用户]引用问题' },
      { message: '[CQ:image,file=secret-file]', expected: '[图片，未读取内容]' },
      { message: '[CQ:record,file=secret-file][CQ:video,file=secret-file][CQ:file,file=secret-file]',
        expected: '[语音，未转写内容][视频，未读取内容][文件，未读取内容]' },
    ].map((item, index) => ({ ...item, userId: String(20100 + index) }));
    assert.equal((await saveBotSettings({ ...botSettings,
      user_whitelist: [...botSettings.user_whitelist, ...mediaCases.map(item => item.userId)] })).status, 200);
    for (const item of mediaCases) {
      const completed = waitForEvent(stream, packet => packet.type === 'log' && packet.data.category === 'auto-reply'
        && packet.data.level === 'success' && packet.data.details.user_id === item.userId);
      const sentReply = waitForEvent(adapter, packet => packet.action === 'send_private_msg' && packet.params?.user_id === item.userId);
      const event = await receive({ user_id: item.userId, message: item.message });
      assert.deepEqual((await sentReply).params.message, [{ type: 'text', data: { text: '[CQ:at,qq=999] fixture plain text' } }]);
      await completed;
      assert.deepEqual(fixtureCalls.at(-1).body.messages, [{ role: 'user', content: item.expected }]);
      // Replaying the same media event must not produce another model request.
      const callCount = fixtureCalls.length;
      await receive(event.payload);
      await waitForNoAdditionalProviderCall(callCount);
    }
    const sentCount = sentPackets.length;
    const providerCallCount = fixtureCalls.length;
    assert.equal(sentCount, mediaCases.length + 1);

    await new Promise(resolve => setTimeout(resolve, 60));
    await receive({ message: [{ type: 'reply', data: { id: 'secret-quote' } },
      { type: 'text', data: { text: 'hold-for-rule-change' } }, { type: 'image', data: { file: 'secret-file' } }] });
    await Promise.race([lateSeen, new Promise((_, reject) => setTimeout(() => reject(new Error('Local fixture did not receive delayed request.')), 3000))]);
    assert.equal(fixtureCalls.length, providerCallCount + 1);
    assert.equal((await saveBotSettings({ ...botSettings, user_whitelist: ['20003'] })).status, 200);
    releaseLateReply();
    releaseLateReply = null;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(sentPackets.length, sentCount, 'Changing the whitelist during media inference must block the stale response from sending.');

    for (const pathname of ['/api/providers', '/api/logs']) {
      const response = await authorized(cookie, pathname);
      assert.equal(response.status, 200);
      assert.equal((await response.text()).includes(providerSecret), false, 'Provider credentials must stay out of reads and logs.');
    }
    assert.equal(sentPackets.length, sentCount);

    const adapterClosed = once(adapter, 'close');
    adapter.close();
    await adapterClosed;
    const eventOnly = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
      authorization: `Bearer ${token}`, 'x-self-id': '10001', 'x-client-role': 'Event',
    });
    testSockets.push(eventOnly);
    await once(eventOnly, 'open', { signal: AbortSignal.timeout(3000) });
    const eventOnlyPayload = { self_id: '10001', post_type: 'message', message_type: 'private', user_id: '20003',
      message_id: ++messageId, message: '[CQ:image,file=secret-file]' };
    const eventOnlyReceived = waitForEvent(stream, packet => packet.type === 'event' && packet.data.payload.message_id === eventOnlyPayload.message_id);
    eventOnly.send(JSON.stringify(eventOnlyPayload));
    await eventOnlyReceived;
    await waitForNoAdditionalProviderCall(providerCallCount + 1);
  });

  await t.test('Provider configuration is authenticated, secret-safe and survives restart', { timeout: 15000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-provider-integration-'));
    const environment = { SESSION_STORE_PATH: path.join(directory, 'sessions.json') };
    t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
    let child = await startServer(t, environment);
    for (const [method, pathname, body] of [
      ['GET', '/api/providers'],
      ['PUT', '/api/providers', '{}'],
      ['POST', '/api/providers/models', '{"provider":"openai"}'],
    ]) {
      const response = await fetch(`${base}${pathname}`, { method, ...(body ? { body } : {}) });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    let cookie = sessionCookie(await login(initialCredentials));
    const read = async () => {
      const response = await authorized(cookie, '/api/providers');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const defaults = await read();
    assert.equal(defaults.active_provider, null);
    assert.equal(defaults.active_model, null);
    assert.deepEqual(defaults.providers.map(provider => provider.id), ['openai', 'claude', 'compatible']);
    assert.equal(Object.hasOwn(defaults.providers[0], 'api_key'), false);
    const missingKey = await authorized(cookie, '/api/providers/models', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'openai' }),
    });
    assert.equal(missingKey.status, 400, 'An authorized route must reject missing credentials before network access.');
    const payload = {
      active_provider: 'openai', active_model: 'integration-model', providers: {
        openai: { base_url: 'https://api.openai.com/v1', api_key: 'provider-secret-should-not-return', models: [{ id: 'integration-model' }] },
        claude: { base_url: 'https://api.anthropic.com', models: [] },
        compatible: { base_url: 'https://example.test/v1', models: [] },
      },
    };
    const saved = await authorized(cookie, '/api/providers', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.providers[0].api_key_configured, true);
    assert.equal(JSON.stringify(savedBody).includes('provider-secret-should-not-return'), false);
    assert.equal(JSON.stringify(await read()).includes('provider-secret-should-not-return'), false);
    const invalidUrl = await authorized(cookie, '/api/providers', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, providers: { ...payload.providers, compatible: { ...payload.providers.compatible, base_url: 'http://example.test/v1' } } }),
    });
    assert.equal(invalidUrl.status, 400);
    await stopServer(child);
    child = await startServer(t, environment);
    cookie = sessionCookie(await login(initialCredentials));
    const restored = await read();
    assert.equal(restored.active_provider, 'openai');
    assert.equal(restored.active_model, 'integration-model');
    assert.equal(restored.providers[0].api_key_configured, true);
    const providerFile = path.join(directory, 'provider-settings.json');
    if (process.platform !== 'win32') assert.equal((await fs.stat(providerFile)).mode & 0o777, 0o600);
  });

  await t.test('Dynamic provider HTTP routes preserve complete drafts, enforce limits and never expose credentials', { timeout: 20000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-dynamic-provider-integration-'));
    const requests = [];
    const fixture = createServer((req, res) => {
      requests.push({ path: req.url, authorization: req.headers.authorization, custom: req.headers['x-fixture-key'] });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fixture-discovered', max_input_tokens: 32000 }] }));
    });
    await new Promise((resolve, reject) => {
      fixture.once('error', reject);
      fixture.listen(0, '127.0.0.1', resolve);
    });
    const fixtureBase = `http://127.0.0.1:${fixture.address().port}`;
    const environment = { SESSION_STORE_PATH: path.join(directory, 'sessions.json') };
    let child;
    t.after(async () => {
      if (child) await stopServer(child);
      await new Promise(resolve => fixture.close(resolve));
      await fs.rm(directory, { recursive: true, force: true });
    });
    child = await startServer(t, environment);
    let cookie = sessionCookie(await login(initialCredentials));
    const send = (pathname, method, value) => authorized(cookie, pathname, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    });
    const read = async () => {
      const response = await authorized(cookie, '/api/providers');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const noCredentials = value => {
      const content = JSON.stringify(value);
      for (const secret of ['http-provider-secret', 'http-header-secret', 'http-access-secret', 'http-additional-secret', 'http-draft-secret']) {
        assert.equal(content.includes(secret), false);
      }
      for (const provider of value.providers || []) {
        assert.equal(Object.hasOwn(provider, 'api_key'), false);
        assert.equal(Object.hasOwn(provider, 'secrets'), false);
        assert.equal(Object.hasOwn(provider, 'additional_secrets'), false);
      }
    };
    const payload = {
      active_provider: 'dynamic_a', active_model: 'fixture-manual', providers: {
        openai: { base_url: 'https://api.openai.com/v1', models: [] },
        claude: { base_url: 'https://api.anthropic.com', models: [] },
        compatible: { base_url: '', models: [] },
        dynamic_a: {
          preset_id: 'fixture-catalog-entry', name: 'Complete HTTP provider', protocol: 'openai-responses', auth_type: 'bearer',
          base_url: fixtureBase + '/v2/responses', models_url: fixtureBase + '/v2/models?type=chat',
          endpoint_is_full_url: true, protocol_detail: 'responses-http-fixture',
          website_url: 'https://example.test/providers?source=fixture#docs', notes: 'Line one\nLine two',
          region: 'us-east-1', api_version: '2024-10-21', template_values: { ACCOUNT_ID: 'fixture-account' },
          api_key: 'http-provider-secret', secrets: { aws_access_key_id: 'http-access-secret', custom_headers: { 'X-Fixture-Key': 'http-header-secret' } },
          additional_secrets: { GEMINI_API_KEY: 'http-additional-secret' }, models: [{ id: 'fixture-manual' }],
        },
        dynamic_b: { name: 'Separate account', protocol: 'account', auth_type: 'oauth', base_url: '', models: [] },
      },
    };
    const initial = await send('/api/providers', 'PUT', payload);
    assert.equal(initial.status, 200);
    assert.equal(initial.headers.get('cache-control'), 'no-store');
    const saved = await initial.json();
    noCredentials(saved);
    assert.equal(requests.length, 0, 'Saving and reading configuration must never discover models implicitly.');
    const provider = saved.providers.find(item => item.id === 'dynamic_a');
    for (const field of ['preset_id', 'name', 'protocol', 'auth_type', 'base_url', 'models_url', 'endpoint_is_full_url',
      'protocol_detail', 'website_url', 'notes', 'region', 'api_version', 'template_values']) {
      assert.deepEqual(provider[field], payload.providers.dynamic_a[field], field);
    }
    assert.equal(provider.api_key_configured, true);
    assert.equal(provider.secrets_configured.custom_headers, true);
    assert.equal(provider.secrets_configured.aws_access_key_id, true);
    assert.deepEqual(provider.additional_secrets_configured, { GEMINI_API_KEY: true });
    assert.deepEqual(await read(), saved);

    const discovered = await send('/api/providers/models', 'POST', { provider: 'dynamic_a' });
    assert.equal(discovered.status, 200);
    const models = await discovered.json();
    noCredentials(models);
    assert.equal(models.provider, 'dynamic_a');
    assert.equal(models.models[0].max_input_tokens, 32000);
    assert.equal(models.models[0].context_window, null);
    assert.deepEqual(requests[0], { path: '/v2/models?type=chat', authorization: 'Bearer http-provider-secret', custom: 'http-header-secret' });
    for (const draft of [
      { provider: 'dynamic_a', clear_api_key: true },
      { provider: 'dynamic_a', models_url: 'https://other.example.test/models' },
      { provider: 'dynamic_a', secrets: { custom_headers: { Host: 'other.example.test' } } },
      { provider: 'dynamic_b' },
    ]) {
      const rejected = await send('/api/providers/models', 'POST', draft);
      assert.equal(rejected.status, 400);
      noCredentials(await rejected.json());
    }
    assert.equal(requests.length, 1, 'Invalid discovery drafts must fail before network access.');
    assert.deepEqual(await read(), saved, 'Discovery drafts must not change saved secrets or models.');

    const draft = await send('/api/providers/models', 'POST', { provider: 'unsaved_instance',
      base_url: fixtureBase + '/v3', models_url: fixtureBase + '/v3/models?type=chat',
      protocol: 'openai', auth_type: 'bearer', protocol_detail: 'unsaved-fixture', template_values: { ACCOUNT_ID: 'draft-account' },
      api_key: 'http-draft-secret', secrets: { custom_headers: { 'X-Fixture-Key': 'http-header-secret' } },
    });
    assert.equal(draft.status, 200);
    assert.equal((await draft.json()).provider, 'unsaved_instance');
    assert.equal(requests[1].authorization, 'Bearer http-draft-secret');
    assert.equal((await read()).providers.some(item => item.id === 'unsaved_instance'), false);

    for (const [pathname, method] of [['/api/providers', 'PUT'], ['/api/providers/models', 'POST']]) {
      const malformed = await authorized(cookie, pathname, { method, body: '{' });
      assert.equal(malformed.status, 400);
      noCredentials(await malformed.json());
      const oversized = await authorized(cookie, pathname, { method, body: ' '.repeat(1024 * 1024) + '{}' });
      assert.equal(oversized.status, 413);
      assert.equal(oversized.headers.get('cache-control'), 'no-store');
      noCredentials(await oversized.json());
    }
    const tooManyModels = structuredClone(payload);
    tooManyModels.active_provider = null;
    tooManyModels.active_model = null;
    tooManyModels.providers.dynamic_a.models = Array.from({ length: 2000 }, (_, index) => ({ id: `http-a-${index}` }));
    tooManyModels.providers.dynamic_b.models = Array.from({ length: 2000 }, (_, index) => ({ id: `http-b-${index}` }));
    tooManyModels.providers.dynamic_c = { ...payload.providers.dynamic_b, models: [{ id: 'http-c-0' }] };
    const overLimit = await send('/api/providers', 'PUT', tooManyModels);
    assert.equal(overLimit.status, 400);
    noCredentials(await overLimit.json());
    const wrongIdType = await send('/api/providers', 'PUT', { ...payload, active_provider: ['dynamic_a'] });
    assert.equal(wrongIdType.status, 400);
    assert.deepEqual(await read(), saved, 'Malformed and oversized writes must leave the complete saved state intact.');

    delete payload.providers.dynamic_a.api_key;
    delete payload.providers.dynamic_a.secrets;
    delete payload.providers.dynamic_a.additional_secrets;
    payload.providers.dynamic_a.clear_secrets = ['custom_headers', 'GEMINI_API_KEY'];
    delete payload.providers.dynamic_b;
    const updated = await send('/api/providers', 'PUT', payload);
    assert.equal(updated.status, 200);
    const expected = await updated.json();
    noCredentials(expected);
    const cleared = expected.providers.find(item => item.id === 'dynamic_a');
    assert.equal(cleared.api_key_configured, true, 'Omitted credentials keep the saved key.');
    assert.equal(cleared.secrets_configured.aws_access_key_id, true);
    assert.equal(cleared.secrets_configured.custom_headers, false);
    assert.deepEqual(cleared.additional_secrets_configured, {});
    assert.equal(expected.providers.some(item => item.id === 'dynamic_b'), false);
    await stopServer(child);
    child = await startServer(t, environment);
    cookie = sessionCookie(await login(initialCredentials));
    assert.deepEqual(await read(), expected);
  });

  await t.test('Reply events remain bound to WS and HTTP source accounts and whitelist dimensions', { timeout: 15000 }, async t => {
    await startServer(t);
    const cookie = sessionCookie(await login(initialCredentials));
    const defaults = { trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false };
    const configure = async settings => assert.equal((await authorized(cookie, '/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(settings),
    })).status, 200);
    await configure({ ...defaults, group_whitelist: ['30003'] });
    const stream = websocket(t, 'ws://127.0.0.1:3003/stream', { cookie });
    const snapshot = waitForEvent(stream, packet => packet.type === 'snapshot');
    await once(stream, 'open', { signal: AbortSignal.timeout(3000) });
    await snapshot;
    const receivedActions = [[], []];
    const connect = async (selfId, index) => {
      const client = websocket(t, 'ws://127.0.0.1:3004/onebot/v11/ws', {
        authorization: `Bearer ${token}`, 'x-self-id': selfId, 'x-client-role': 'Universal',
      });
      client.on('message', raw => {
        const packet = JSON.parse(raw.toString());
        if (!packet.action) return;
        receivedActions[index].push(packet);
        client.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: packet.echo }));
      });
      await once(client, 'open', { signal: AbortSignal.timeout(3000) });
      return client;
    };
    const first = await connect('10001', 0);
    let messageId = 81000;
    const receive = async (client, extra = {}) => {
      const payload = { self_id: 10001, post_type: 'message', message_type: 'group', group_id: 30003,
        user_id: 20002, message_id: ++messageId, message: 'any received message', ...extra };
      const received = waitForEvent(stream, packet => packet.type === 'event' && packet.data.payload.message_id === payload.message_id);
      if (client) client.send(JSON.stringify(payload));
      else {
        const body = JSON.stringify(payload);
        assert.equal((await fetch('http://127.0.0.1:3006/onebot/v11/event', { method: 'POST', body,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
            'x-signature': `sha1=${crypto.createHmac('sha1', httpSecret).update(body).digest('hex')}` },
        })).status, 200);
      }
      return (await received).data;
    };
    const send = (event, action = 'send_group_msg', target = { group_id: '30003' }) => authorized(cookie, '/api/actions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, params: { ...target, message: 'reply' }, event_id: event.id }),
    });
    const group = await receive(first);
    assert.equal((await send(group)).status, 200);
    const privateEvent = await receive(first, { message_type: 'private' });
    assert.equal((await send(privateEvent, 'send_private_msg', { user_id: 20002 })).status, 403, 'An empty user whitelist does not open private messages when a group whitelist is configured.');
    await configure({ ...defaults, user_whitelist: ['20002'] });
    assert.equal((await send(group)).status, 403, 'An empty group whitelist does not open groups when a user whitelist is configured.');
    await configure({ ...defaults, group_whitelist: ['30003'] });
    const second = await connect('40004', 1);
    assert.equal((await send(group)).status, 403, 'An old account event cannot be replayed through the newly selected account.');
    const mismatched = await receive(first, { self_id: 40004 });
    assert.equal((await send(mismatched)).status, 403, 'Payload self_id cannot override a reverse WebSocket handshake account.');
    const current = await receive(second, { self_id: 40004 });
    assert.equal((await send(current)).status, 200);
    const oldHttp = await receive(null, { self_id: 10001 });
    assert.equal((await send(oldHttp)).status, 403);
    const currentHttp = await receive(null, { self_id: 40004 });
    assert.equal((await send(currentHttp)).status, 200);
    assert.equal(receivedActions[0].length, 1);
    assert.equal(receivedActions[1].length, 2, 'Both WS and HTTP events must route only to their current source account API client.');
  });

  await t.test('System version and Docker update requests require authentication and preserve bounded control files', { timeout: 15000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onebot-system-update-integration-'));
    t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
    await startServer(t, { SESSION_STORE_PATH: path.join(directory, 'sessions.json'), UPDATE_STATE_DIR: path.join(directory, 'updates') });
    for (const [method, endpoint] of [['GET', '/api/system/version'], ['POST', '/api/system/check-updates'], ['POST', '/api/system/update'], ['PUT', '/api/system/update-settings']]) {
      const response = await fetch(base + endpoint, { method });
      assert.equal(response.status, 401); assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    const cookie = sessionCookie(await login(initialCredentials));
    let response = await authorized(cookie, '/api/system/version');
    assert.equal(response.status, 200);
    let value = await response.json();
    const currentVersion = require('../package.json').version;
    const [major, minor, patch] = currentVersion.split('.').map(Number);
    const nextVersion = `${major}.${minor}.${patch + 1}`;
    assert.equal(value.current_version, currentVersion);
    assert.equal(value.updater.connected, false);
    assert.equal(value.updater.settings.auto_update, false);
    response = await authorized(cookie, '/api/system/update-settings', { method: 'PUT', body: JSON.stringify({ auto_update: true, interval_minutes: 60 }) });
    assert.equal(response.status, 503);
    await fs.writeFile(path.join(directory, 'updates', 'status.json'), JSON.stringify({ heartbeat_at: new Date().toISOString(), phase: 'idle' }), { mode: 0o600 });
    await fs.writeFile(path.join(directory, 'updates', 'release.json'), JSON.stringify({ latest: { version: nextVersion, tag: `v${nextVersion}` }, checked_at: new Date().toISOString() }), { mode: 0o600 });
    response = await authorized(cookie, '/api/system/update-settings', { method: 'PUT', body: JSON.stringify({ auto_update: true, interval_minutes: 15 }) });
    assert.equal(response.status, 200);
    value = await response.json(); assert.equal(value.updater.settings.auto_update, true);
    for (const body of [{ version: '0.0.0' }, { version: `${nextVersion};exit` }, { version: nextVersion, command: 'docker stop anything' }]) {
      response = await authorized(cookie, '/api/system/update', { method: 'POST', body: JSON.stringify(body) });
      assert.ok([400, 409].includes(response.status));
    }
    const queued = await Promise.all([1, 2].map(() => authorized(cookie, '/api/system/update', { method: 'POST', body: JSON.stringify({ version: nextVersion }) })));
    assert.deepEqual(queued.map(r => r.status).sort(), [202, 409]);
    const request = JSON.parse(await fs.readFile(path.join(directory, 'updates', 'request.json'), 'utf8'));
    assert.equal(request.version, nextVersion);
    assert.deepEqual(Object.keys(request).sort(), ['id', 'requested_at', 'version']);
    if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(directory, 'updates', 'request.json'))).mode & 0o777, 0o600);
  });

  await t.test('Repeated login attempts are limited', { timeout: 15000 }, async t => {
    await startServer(t);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await login({ username: 'incorrect-administrator', password: 'incorrect-login-value' })).status, 401);
    }
    const limited = await login(initialCredentials);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    assert.equal(limited.headers.has('set-cookie'), false);
  });
});
