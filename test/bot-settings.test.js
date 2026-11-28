const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { authorizeReplyAction, createBotSettingsStore, leadingMessageText, normalizeSettings } = require('../src/bot-settings');

const empty = () => ({ trigger_commands: [], user_whitelist: [], group_whitelist: [] });
const settings = overrides => ({ ...empty(), ...overrides });
const fails = (operation, status) => assert.throws(operation, error => error.statusCode === status);
function storeFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onebot-bot-settings-'));
  const filePath = path.join(directory, 'private', 'bot-settings.json');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, filePath, create: () => createBotSettingsStore({ filePath }) };
}
function reply(overrides = {}) {
  const event = {
    id: crypto.randomUUID(), source: 'reverse-ws',
    payload: { self_id: 10001, post_type: 'message', message_type: 'private', user_id: 20002, message: '/help hello' },
  };
  return { action: 'send_private_msg', params: { user_id: '20002', message: 'reply' }, eventId: event.id,
    event, sourceSelfId: '10001', currentSelfId: '10001', ...overrides };
}

test('Settings normalize whitespace and stable duplicates using Unicode code point limits', () => {
  assert.deepEqual(normalizeSettings(settings({ trigger_commands: [' /help ', '', '/help', '😀'.repeat(32)], user_whitelist: [' 20002 ', '', '20002'] })),
    settings({ trigger_commands: ['/help', '😀'.repeat(32)], user_whitelist: ['20002'] }));
  for (const value of [null, [], {}, { ...empty(), extra: [] }, settings({ user_whitelist: [20002] }),
    settings({ trigger_commands: ['😀'.repeat(33)] }), settings({ trigger_commands: ['a b'] }),
    settings({ trigger_commands: ['[CQ:at,qq=1]'] }), settings({ trigger_commands: ['a\u0000b'] }),
    settings({ trigger_commands: Array.from({ length: 33 }, (_, i) => `/${i}`) }),
    settings({ user_whitelist: ['0'] }), settings({ user_whitelist: ['01'] }), settings({ user_whitelist: ['1'.repeat(21)] }),
    settings({ group_whitelist: Array.from({ length: 501 }, (_, i) => String(i + 1)) }),
    settings({ trigger_commands: Array(1001).fill('') })]) fails(() => normalizeSettings(value), 400);
  assert.equal(normalizeSettings(settings({ user_whitelist: ['9'.repeat(20)] })).user_whitelist[0].length, 20);
});

test('Settings atomically persist, reload and return independent copies', t => {
  const fixture = storeFixture(t);
  const store = fixture.create();
  assert.deepEqual(store.get(), empty());
  assert.equal(fs.existsSync(fixture.filePath), false);
  const expected = settings({ trigger_commands: ['/help'], group_whitelist: ['30003'] });
  const written = store.put(expected);
  written.trigger_commands.push('mutated');
  assert.deepEqual(store.get(), expected);
  assert.deepEqual(fixture.create().get(), expected);
  assert.deepEqual(fs.readdirSync(path.dirname(fixture.filePath)), ['bot-settings.json']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(fixture.filePath).mode & 0o777, 0o600);
});

test('A failed settings commit preserves the previous in-memory restrictions', t => {
  const fixture = storeFixture(t);
  const store = fixture.create();
  const restricted = settings({ user_whitelist: ['20002'] });
  store.put(restricted);
  fs.unlinkSync(fixture.filePath);
  fs.mkdirSync(fixture.filePath);
  fails(() => store.put(empty()), 503);
  assert.deepEqual(store.get(), restricted);
  assert.deepEqual(fs.readdirSync(path.dirname(fixture.filePath)), ['bot-settings.json']);
});

test('Malformed, unsupported or invalid persisted settings fail startup closed', t => {
  const fixture = storeFixture(t);
  fs.mkdirSync(path.dirname(fixture.filePath), { recursive: true });
  for (const content of ['{', '{}', JSON.stringify({ version: 2, settings: empty() }),
    JSON.stringify({ version: 1, settings: settings({ user_whitelist: ['0'] }) }), ' '.repeat(65537)]) {
    fs.writeFileSync(fixture.filePath, content);
    assert.throws(() => fixture.create(), /无法安全读取/);
  }
  fs.unlinkSync(fixture.filePath);
  fs.mkdirSync(fixture.filePath);
  assert.throws(() => fixture.create(), /无法安全读取/);
});

test('Command extraction trusts canonical messages and stops at non-text segments', () => {
  assert.equal(leadingMessageText({ message: '  /help text', message_segments: [{ type: 'text', data: { text: '/spoof' } }] }), '/help text');
  assert.equal(leadingMessageText({ message: 'actual', raw_message: '/help' }), 'actual');
  assert.equal(leadingMessageText({ raw_message: ' /help &#91;x&#93;&amp;' }), '/help [x]&');
  assert.equal(leadingMessageText({ message: '[CQ:at,qq=10001]/help' }), '\ufffc');
  assert.equal(leadingMessageText({ message: '/help[CQ:image,file=x]' }), '/help\ufffc');
  assert.equal(leadingMessageText({ message: '[CQ:text,text=/help]' }), '\ufffc');
  assert.equal(leadingMessageText({ message: [{ type: 'text', data: { text: '  /he' } }, { type: 'text', data: { text: 'lp' } }] }), '/help');
  assert.equal(leadingMessageText({ message: [{ type: 'at', data: { qq: 10001 } }, { type: 'text', data: { text: '/help' } }] }), '\ufffc');
  assert.equal(leadingMessageText({ message: [{ type: 'text', data: { text: '/help' } }, { type: 'image', data: { file: 'x' } }] }), '/help\ufffc');
});

test('Empty rules preserve existing actions and read-only actions are unrestricted', () => {
  assert.equal(authorizeReplyAction(empty(), { action: 'send_private_msg' }), null);
  assert.equal(authorizeReplyAction(settings({ user_whitelist: ['20002'] }), { action: 'get_status' }), null);
});

test('Reply rules require a real received event, source account and matching target', () => {
  const configured = settings({ trigger_commands: ['/help'] });
  const request = reply();
  assert.equal(authorizeReplyAction(configured, request), '10001');
  for (const eventId of [undefined, null, 'not-an-event']) fails(() => authorizeReplyAction(configured, { ...request, eventId }), 400);
  for (const override of [{ event: undefined }, { eventId: crypto.randomUUID() }, { currentSelfId: '30003' },
    { sourceSelfId: '30003' }, { sourceSelfId: undefined }, { params: { user_id: '30003' } }]) {
    fails(() => authorizeReplyAction(configured, { ...request, ...override }), 403);
  }
  for (const event of [{ ...request.event, source: 'preview' },
    { ...request.event, payload: { ...request.event.payload, post_type: 'message_sent' } },
    { ...request.event, payload: { ...request.event.payload, self_id: 30003 } },
    { ...request.event, payload: { ...request.event.payload, user_id: 10001 } },
    { ...request.event, payload: { ...request.event.payload, sender: { user_id: 30003 } } }]) {
    fails(() => authorizeReplyAction(configured, { ...request, event }), 403);
  }
  assert.equal(authorizeReplyAction(configured, { ...request, event: { ...request.event, source: 'http-post' } }), '10001');
});

test('Whitelists gate each conversation dimension independently and current settings apply', () => {
  const request = reply();
  assert.equal(authorizeReplyAction(settings({ user_whitelist: ['20002'] }), request), '10001');
  fails(() => authorizeReplyAction(settings({ user_whitelist: ['30003'] }), request), 403);
  fails(() => authorizeReplyAction(settings({ group_whitelist: ['30003'] }), request), 403);
  const group = { ...request, action: 'send_group_msg', params: { group_id: 30003 }, event: {
    ...request.event, payload: { ...request.event.payload, message_type: 'group', group_id: 30003, user_id: 40004 },
  } };
  assert.equal(authorizeReplyAction(settings({ group_whitelist: ['30003'] }), group), '10001');
  fails(() => authorizeReplyAction(settings({ user_whitelist: ['40004'] }), group), 403);
});

test('Commands require a true prefix and whitespace or actual message end', () => {
  const configured = settings({ trigger_commands: ['/help'] });
  const request = reply();
  for (const message of ['/help', ' \n/help\targument', '/help [CQ:image,file=x]',
    [{ type: 'text', data: { text: '/he' } }, { type: 'text', data: { text: 'lp' } }]]) {
    assert.equal(authorizeReplyAction(configured, { ...request, event: { ...request.event, payload: { ...request.event.payload, message } } }), '10001');
  }
  for (const message of ['/helpful', 'x /help', '[CQ:at,qq=1]/help', '/help[CQ:image,file=x]',
    [{ type: 'image', data: { file: '/help' } }, { type: 'text', data: { text: '/help' } }],
    [{ type: 'text', data: { text: '/help' } }, { type: 'at', data: { qq: 1 } }]]) {
    fails(() => authorizeReplyAction(configured, { ...request, event: { ...request.event, payload: { ...request.event.payload, message } } }), 403);
  }
  fails(() => authorizeReplyAction(settings({ trigger_commands: ['/changed'] }), request), 403);
});
