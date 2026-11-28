const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { WebSocket, WebSocketServer } = require('ws');
const { createWebSocketHeartbeat } = require('../src/websocket-heartbeat');

async function setup(t) {
  const heartbeat = createWebSocketHeartbeat({ intervalMs: 80 });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const connections = [];
  server.on('connection', client => {
    client.on('error', () => {});
    connections.push(client);
    heartbeat.add(client);
  });
  t.after(async () => {
    heartbeat.stop();
    for (const client of server.clients) client.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  return {
    heartbeat,
    connections,
    async connect(options = {}) {
      const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`, options);
      client.on('error', () => {});
      await once(client, 'open', { signal: AbortSignal.timeout(3000) });
      return client;
    },
  };
}

function waitForPings(client, count) {
  return new Promise(resolve => {
    let received = 0;
    const onPing = () => {
      if (++received < count) return;
      client.off('ping', onPing);
      resolve();
    };
    client.on('ping', onPing);
  });
}

test('A half-open connection is terminated when it does not answer native WebSocket pings', { timeout: 5000 }, async t => {
  const { connect, connections } = await setup(t);
  const client = await connect({ autoPong: false });
  const serverClient = connections[0];
  const serverClosed = once(serverClient, 'close');
  const [code] = await once(client, 'close');
  await serverClosed;
  assert.equal(code, 1006);
  assert.equal(serverClient.readyState, WebSocket.CLOSED);
  assert.equal(serverClient.listenerCount('pong'), 0, 'Closing a client must remove its heartbeat listeners.');
});

test('A responsive connection stays connected without sending OneBot events', { timeout: 5000 }, async t => {
  const { connect, connections } = await setup(t);
  const client = await connect();
  await waitForPings(client, 4);
  assert.equal(client.readyState, WebSocket.OPEN);
  assert.equal(connections[0].readyState, WebSocket.OPEN);
});

test('One unresponsive client does not disconnect another responsive client', { timeout: 5000 }, async t => {
  const { connect, connections } = await setup(t);
  const responsive = await connect();
  const unresponsive = await connect({ autoPong: false });
  await Promise.all([once(unresponsive, 'close'), waitForPings(responsive, 4)]);
  assert.equal(unresponsive.readyState, WebSocket.CLOSED);
  assert.equal(responsive.readyState, WebSocket.OPEN);
  assert.equal(connections[0].readyState, WebSocket.OPEN);
});

test('Stopping the heartbeat clears monitoring without closing clients', { timeout: 5000 }, async t => {
  const { heartbeat, connect, connections } = await setup(t);
  const client = await connect();
  let pings = 0;
  client.on('ping', () => { pings += 1; });
  await waitForPings(client, 2);
  const closeListeners = connections[0].listenerCount('close');
  heartbeat.stop();
  heartbeat.stop();
  const beforeStop = pings;
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(pings, beforeStop, 'Stopping monitoring must clear its interval.');
  assert.equal(client.readyState, WebSocket.OPEN);
  assert.equal(connections[0].listenerCount('pong'), 0);
  assert.equal(connections[0].listenerCount('close'), closeListeners - 1);
});
