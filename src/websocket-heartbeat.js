const { WebSocket } = require('ws');

function createWebSocketHeartbeat({ intervalMs = 30_000 } = {}) {
  const clients = new Map();
  let stopped = false;
  const timer = setInterval(() => {
    for (const [client, heartbeat] of clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (!heartbeat.alive) {
        client.terminate();
        continue;
      }
      heartbeat.alive = false;
      client.ping(error => {
        if (error) client.terminate();
      });
    }
  }, intervalMs);
  timer.unref();

  function add(client) {
    if (stopped || clients.has(client)) return;
    const heartbeat = { alive: true };
    const onPong = () => { heartbeat.alive = true; };
    const cleanup = () => {
      client.off('pong', onPong);
      client.off('close', cleanup);
      clients.delete(client);
    };
    heartbeat.cleanup = cleanup;
    clients.set(client, heartbeat);
    client.on('pong', onPong);
    client.once('close', cleanup);
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
    for (const heartbeat of clients.values()) heartbeat.cleanup();
  }

  return { add, stop };
}

module.exports = { createWebSocketHeartbeat };
