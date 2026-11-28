import assert from 'node:assert/strict'
import test from 'node:test'
import { canSendMessage, getAccountOnline, getGatewayPresentation } from './gateway.js'

test('A connected API transport does not imply an online QQ account', () => {
  const bot = { status: 'connected', api_available: true, account_online: false, good: true }
  assert.equal(getAccountOnline(bot), false)
  assert.equal(canSendMessage(bot), false)

  bot.account_online = true
  assert.equal(getAccountOnline(bot), true)
  assert.equal(canSendMessage(bot), true)
})

test('Missing or invalid account status stays unknown while preserving available API capabilities', () => {
  for (const account_online of [undefined, null, 'false', 'true', 0, 1]) {
    const bot = { status: 'connected', api_available: true, account_online }
    assert.equal(getAccountOnline(bot), null)
    assert.equal(canSendMessage(bot), true)
  }
})

test('HTTP-only account status remains visible without enabling message sending', () => {
  for (const account_online of [true, false, null]) {
    const bot = { status: 'disconnected', api_available: true, account_online }
    assert.equal(getAccountOnline(bot), account_online)
    assert.equal(canSendMessage(bot), false)
  }
  const clearedOnDisconnect = { status: 'disconnected', api_available: false, account_online: null }
  assert.equal(getAccountOnline(clearedOnDisconnect), null)
  assert.equal(getAccountOnline(), null)
  assert.equal(canSendMessage(), false)
})

test('An online account with an event-only connection cannot send messages', () => {
  const bot = { status: 'connected', api_available: false, account_online: true }
  assert.equal(getAccountOnline(bot), true)
  assert.equal(canSendMessage(bot), false)
})

test('Connected transport with an offline QQ account shows an offline status instead of green connected', () => {
  const bot = { status: 'connected', self_id: '10001', api_available: true, account_online: false, account_good: true }
  const status = getGatewayPresentation(bot, true)
  assert.equal(status.label, 'QQ 账号已离线')
  assert.equal(status.value, '账号离线')
  assert.match(status.note, /重新登录 QQ/)
  assert.equal(status.online, false)
  assert.equal(status.offline, true)

  const recovered = getGatewayPresentation({ ...bot, account_online: true }, true)
  assert.equal(recovered.label, 'QQ 账号在线')
  assert.equal(recovered.value, '账号在线')
  assert.match(recovered.note, /QQ 10001/)
  assert.equal(recovered.online, true)
  assert.equal(recovered.offline, false)
})

test('Unconfirmed and disconnected states override stale account presence', () => {
  for (const account_online of [true, false, null]) {
    const bot = { status: 'connected', account_online }
    const syncing = getGatewayPresentation(bot, false)
    assert.equal(syncing.label, '状态待同步')
    assert.equal(syncing.online, false)
    assert.equal(syncing.offline, false)

    const disconnected = getGatewayPresentation({ ...bot, status: 'disconnected' }, true)
    assert.equal(disconnected.label, '网关未连接')
    assert.equal(disconnected.value, '未连接')
    assert.equal(disconnected.online, false)
    assert.equal(disconnected.offline, true)
  }
  assert.equal(getGatewayPresentation().label, '状态待同步')
})

test('Only explicit online presence on a connected gateway receives a green indicator', () => {
  for (const account_online of [undefined, null, 'false', 'true', 0, 1]) {
    const status = getGatewayPresentation({ status: 'connected', account_online }, true)
    assert.equal(status.label, '账号状态待确认')
    assert.equal(status.value, '状态未知')
    assert.equal(status.online, false)
    assert.equal(status.offline, false)
  }
  const eventOnly = { status: 'connected', api_available: false, account_online: true }
  assert.equal(getGatewayPresentation(eventOnly, true).online, true)
  assert.equal(canSendMessage(eventOnly), false)
})
