import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { connectionConfigJson, connectionSourceLabel, isLoopbackConnection, normalizeConnectionUrl } from '../frontend/utils/connection-config.js'

const require = createRequire(import.meta.url)
const backend = require('../src/connection-config.js')

test('Connection endpoints support hostnames, IPs, IPv6, explicit ports and complete WS paths', () => {
  const examples = new Map([
    ['172.23.0.1', 'ws://172.23.0.1:3004/onebot/v11/ws'],
    ['bot.example.com', 'ws://bot.example.com:3004/onebot/v11/ws'],
    ['bot.example.com:4004', 'ws://bot.example.com:4004/onebot/v11/ws'],
    ['localhost', 'ws://localhost:3004/onebot/v11/ws'],
    ['127.0.0.1', 'ws://127.0.0.1:3004/onebot/v11/ws'],
    ['[2001:db8::1]', 'ws://[2001:db8::1]:3004/onebot/v11/ws'],
    ['2001:db8::1', 'ws://[2001:db8::1]:3004/onebot/v11/ws'],
    ['[2001:db8::1]:4004', 'ws://[2001:db8::1]:4004/onebot/v11/ws'],
    [' wss://BOT.EXAMPLE.COM:8443/custom/ws ', 'wss://bot.example.com:8443/custom/ws'],
    ['wss://bot.example.com/proxy/onebot/v11/ws', 'wss://bot.example.com/proxy/onebot/v11/ws'],
    ['ws://bot.example.com:3004', 'ws://bot.example.com:3004/onebot/v11/ws'],
    ['wss://bot.example.com/', 'wss://bot.example.com/'],
    ['bot.example.com:80', 'ws://bot.example.com/onebot/v11/ws'],
  ])
  for (const [input, expected] of examples) {
    assert.equal(normalizeConnectionUrl(input), expected, input)
    assert.equal(backend.normalizeConnectionUrl(input), expected, `Backend parity: ${input}`)
  }
})

test('Connection endpoints reject unsafe or ambiguous authority, query, hash and listening addresses', () => {
  for (const input of ['', null, {}, 3004, 'https://bot.example.com/ws', 'http://bot.example.com',
    'ws://user:password@bot.example.com/ws', 'ws://@bot.example.com/ws', 'user@bot.example.com',
    'ws://bot.example.com/ws?token=secret', 'wss://bot.example.com/ws#secret', 'wss://bot.example.com/?',
    'ws:///bot.example.com/ws', 'ws://bot.example.com\\@other.example/ws', 'ws://bot.example.com/\nws',
    'bot.example.com/path', 'bot.example.com:99999', 'bot.example.com:0', 'bad host', '-invalid.example',
    '0.0.0.0', '[::]', '::', 'ws://0.0.0.0:3004/onebot/v11/ws', 'wss://[::]/ws', 'x'.repeat(2049)]) {
    assert.equal(normalizeConnectionUrl(input), '', String(input))
    assert.equal(backend.normalizeConnectionUrl(input), '', `Backend parity: ${String(input)}`)
  }
})

test('Connection metadata prioritizes explicit deployment settings and never guesses a public control-panel host', () => {
  const options = { publicWsUrl: 'wss://public.example/proxy/ws', advertisedHost: '172.23.0.1', connectedUrl: 'ws://172.23.0.2:3004/onebot/v11/ws' }
  assert.deepEqual(backend.connectionMetadata(options), { url: options.publicWsUrl, source: 'public_ws_url', requires_host: false })
  delete options.publicWsUrl
  assert.deepEqual(backend.connectionMetadata(options), { url: 'ws://172.23.0.1:3004/onebot/v11/ws', source: 'advertised_host', requires_host: false })
  delete options.advertisedHost
  assert.deepEqual(backend.connectionMetadata(options), { url: options.connectedUrl, source: 'active_connection', requires_host: false })
  assert.deepEqual(backend.connectionMetadata(), { url: '', source: 'manual', requires_host: true })
  assert.deepEqual(backend.connectionMetadata({ publicWsUrl: 'https://console.example', advertisedHost: '172.23.0.1' }), { url: '', source: 'public_ws_url', requires_host: true })
})

test('Automatic connection metadata excludes loopback while explicit local deployment settings remain usable', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', 'test.localhost']) {
    assert.equal(isLoopbackConnection(host), true)
    assert.equal(backend.connectionMetadata({ connectedUrl: normalizeConnectionUrl(host) }).requires_host, true)
    assert.equal(backend.connectionMetadata({ advertisedHost: host }).requires_host, false)
  }
  assert.equal(isLoopbackConnection('172.23.0.1'), false)
  assert.equal(isLoopbackConnection('wss://example.com/ws'), false)
  assert.equal(isLoopbackConnection('invalid/path'), false)
})

test('Generated NapCat JSON adds one reverse WS client with the agreed safe defaults', () => {
  const url = 'ws://172.23.0.1:3004/onebot/v11/ws'
  const config = backend.createNapcatConfig(url, 'fixture-token')
  assert.deepEqual(config, { network: { websocketClients: [{ name: 'onebot-desk', enable: true, url,
    messagePostFormat: 'array', reportSelfMessage: false, reconnectInterval: 5000, token: 'fixture-token', debug: false, heartInterval: 30000 }] } })
  assert.equal('httpServers' in config.network, false, 'A generated partial entry must not overwrite an existing HTTP configuration.')
  assert.deepEqual(JSON.parse(connectionConfigJson(config)), config)
  assert.equal(connectionSourceLabel('active_connection'), '当前适配器已使用的接入地址')
  assert.equal(connectionSourceLabel('unknown'), '填写适配器可访问的地址')
})
