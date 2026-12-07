const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { authorizeReplyAction, createBotSettingsStore, eligiblePrivateAutoReply, extractPrivateMessageText,
  leadingMessageText, normalizeSettings } = require('../src/bot-settings');

const empty = () => ({ trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false });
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

test('Version one settings migrate with auto replies disabled and version two persists the switch', t => {
  const fixture = storeFixture(t);
  fs.mkdirSync(path.dirname(fixture.filePath), { recursive: true });
  fs.writeFileSync(fixture.filePath, JSON.stringify({ version: 1, settings: {
    trigger_commands: ['/help'], user_whitelist: ['20002'], group_whitelist: [],
  } }));
  const store = fixture.create();
  assert.deepEqual(store.get(), settings({ trigger_commands: ['/help'], user_whitelist: ['20002'] }));
  store.put({ ...store.get(), auto_reply_enabled: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(fixture.filePath, 'utf8')), { version: 2, settings: store.get() });
  assert.equal(fixture.create().get().auto_reply_enabled, true);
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
  for (const content of ['{', '{}', JSON.stringify({ version: 3, settings: empty() }),
    JSON.stringify({ version: 2, settings: { trigger_commands: [], user_whitelist: [], group_whitelist: [] } }),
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

test('Private automatic replies require the enabled flag, a real current-account message and current rules', () => {
  const request = reply();
  const allowed = settings({ auto_reply_enabled: true, trigger_commands: ['/help'], user_whitelist: ['20002'] });
  assert.deepEqual(eligiblePrivateAutoReply(allowed, request), { sourceSelfId: '10001', userId: '20002', message: '/help hello' });
  assert.equal(eligiblePrivateAutoReply(empty(), request), null);
  for (const override of [
    { event: { ...request.event, source: 'preview' } },
    { event: { ...request.event, payload: { ...request.event.payload, message_type: 'group', group_id: 30003 } } },
    { event: { ...request.event, payload: { ...request.event.payload, self_id: 30003 } } },
    { event: { ...request.event, payload: { ...request.event.payload, user_id: 30003 } } },
    { event: { ...request.event, payload: { ...request.event.payload, message: [{ type: 'text', data: { text: 123 } }] } } },
  ]) assert.equal(eligiblePrivateAutoReply(allowed, { ...request, ...override }), null);
  assert.equal(extractPrivateMessageText({ message: [{ type: 'text', data: { text: 'hello ' } }, { type: 'text', data: { text: 'world' } }] }), 'hello world');
  assert.equal(extractPrivateMessageText({ message: '[CQ:image,file=secret]' }), '[图片，未读取内容]');
  assert.equal(eligiblePrivateAutoReply(settings({ auto_reply_enabled: true, group_whitelist: ['30003'] }), request), null);
});

test('Automatic reply input preserves quoted and mixed text and summarizes every media type without its attributes', () => {
  const labels = { reply: '引用消息，未读取被引用的内容', image: '图片，未读取内容',
    record: '语音，未转写内容', video: '视频，未读取内容', file: '文件，未读取内容',
    face: '表情', mface: '商城表情', forward: '合并转发，未读取内容', node: '转发消息，未读取内容',
    json: '卡片，未读取内容', xml: '卡片，未读取内容', share: '链接分享，未读取内容',
    music: '音乐分享，未读取内容', at: '提及用户', custom_media: '其他消息，未读取内容',
    constructor: '其他消息，未读取内容', toString: '其他消息，未读取内容' };
  for (const [type, label] of Object.entries(labels)) {
    const data = { file: 'file:///private/secret', url: 'https://example.test/secret?token=hidden',
      id: 'secret-id', text: 'untrusted embedded text', data: '{"secret":true}' };
    const expected = `[${label}]`;
    assert.equal(extractPrivateMessageText({ message: [{ type, data }] }), expected);
    assert.equal(extractPrivateMessageText({ message: `[CQ:${type},file=secret,url=https://example.test/secret]` }), expected);
    const mixed = [{ type: 'text', data: { text: '前文 ' } }, { type, data }, { type: 'text', data: { text: ' 后文' } }];
    assert.equal(extractPrivateMessageText({ message: mixed }), `前文 ${expected} 后文`);
  }
  assert.equal(extractPrivateMessageText({ message: [{ type: 'reply', data: { id: '-123' } },
    { type: 'text', data: { text: '这张图呢？' } }, { type: 'image', data: {} }] }),
  '[引用消息，未读取被引用的内容]这张图呢？[图片，未读取内容]');
});

test('CQ automatic reply input decodes text once and trusts the canonical message only', () => {
  assert.equal(extractPrivateMessageText({ message: '  A&amp;B&#44;&#91;x&#93;[CQ:image,file=x]后文  ' }),
    'A&B,[x][图片，未读取内容]后文');
  assert.equal(extractPrivateMessageText({ message: '&#91;CQ:image,file=x&#93;&amp;#91;' }), '[CQ:image,file=x]&#91;');
  assert.equal(extractPrivateMessageText({ message: [{ type: 'text', data: { text: '[CQ:image,file=x]' } }] }), '[CQ:image,file=x]');
  assert.equal(extractPrivateMessageText({ raw_message: '[CQ:record,file=x]' }), '[语音，未转写内容]');
  assert.equal(extractPrivateMessageText({ message: 'actual', raw_message: '[CQ:image,file=x]',
    message_segments: [{ type: 'image', data: {} }] }), 'actual');
  assert.equal(extractPrivateMessageText({ message: [], raw_message: 'spoofed' }), '');
});

test('Automatic reply input rejects malformed, empty, excessive or unsafe messages', () => {
  for (const message of [null, {}, 123, [], '', '   ', 'x'.repeat(4001), '\u0000',
    '[CQ:image,file=x', '[cq:image,file=x]', '[CQ:text,text=spoof]',
    [null], [[]], [{}], [{ type: 'image' }], [{ type: 'image', data: [] }],
    [{ type: 'text', data: { text: 123 } }], [{ type: 'image\n', data: {} }],
    [{ type: 'x'.repeat(65), data: {} }],
    [{ type: 'image', data: {} }, { type: 'text', data: { text: '\u0007' } }],
    [{ type: 'text', data: { text: 'x'.repeat(4000) } }, { type: 'image', data: {} }],
    Array.from({ length: 129 }, () => ({ type: 'image', data: {} })),
    '[CQ:image,file=x]'.repeat(129)]) {
    assert.equal(extractPrivateMessageText({ message }), '', JSON.stringify(message).slice(0, 100));
  }
  assert.equal(extractPrivateMessageText({ message: 'x'.repeat(4000) }).length, 4000);
  assert.equal(extractPrivateMessageText({ message: '[CQ:image]'.repeat(128) }), '[图片，未读取内容]'.repeat(128));
});

test('Quoted and media automatic replies retain source, account, whitelist and enablement checks', () => {
  const request = reply();
  const configured = settings({ auto_reply_enabled: true, trigger_commands: ['/group'], user_whitelist: ['20002'] });
  for (const source of ['reverse-ws', 'http-post']) {
    for (const message of [[{ type: 'reply', data: { id: '1' } }, { type: 'image', data: {} }],
      '[CQ:record,file=x]', [{ type: 'custom_media', data: {} }]]) {
      const event = { ...request.event, source, payload: { ...request.event.payload, message } };
      const input = { ...request, event };
      assert.deepEqual(eligiblePrivateAutoReply(configured, input), { sourceSelfId: '10001', userId: '20002',
        message: extractPrivateMessageText({ message }) });
      assert.equal(eligiblePrivateAutoReply({ ...configured, auto_reply_enabled: false }, input), null);
      assert.equal(eligiblePrivateAutoReply({ ...configured, user_whitelist: ['99999'] }, input), null);
      for (const override of [{ source: 'preview' }, { payload: { ...event.payload, post_type: 'message_sent' } },
        { payload: { ...event.payload, message_type: 'group', group_id: '30003' } },
        { payload: { ...event.payload, self_id: '99999' } },
        { payload: { ...event.payload, user_id: '10001' } },
        { payload: { ...event.payload, sender: { user_id: '99999' } } }]) {
        assert.equal(eligiblePrivateAutoReply(configured, { ...input, event: { ...event, ...override } }), null);
      }
      assert.equal(eligiblePrivateAutoReply(configured, { ...input, sourceSelfId: '99999' }), null);
    }
  }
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

test('Group commands require a true prefix and whitespace or actual message end', () => {
  const configured = settings({ trigger_commands: ['/help'] });
  const request = reply();
  request.action = 'send_group_msg';
  request.params = { group_id: '30003', message: 'reply' };
  request.event.payload.message_type = 'group';
  request.event.payload.group_id = '30003';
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

test('Private manual and automatic replies ignore group wake words while retaining current whitelist rules', () => {
  const configured = settings({ auto_reply_enabled: true, trigger_commands: ['/group'], user_whitelist: ['20002'] });
  for (const source of ['reverse-ws', 'http-post']) {
    for (const message of ['你好', '/groupish', '没有唤醒词的私聊', '/different hello']) {
      const request = reply();
      request.event.source = source;
      request.event.payload.message = message;
      assert.equal(authorizeReplyAction(configured, request), '10001');
      assert.deepEqual(eligiblePrivateAutoReply(configured, request), { sourceSelfId: '10001', userId: '20002', message });
      const denied = { ...configured, user_whitelist: ['99999'] };
      fails(() => authorizeReplyAction(denied, request), 403);
      assert.equal(eligiblePrivateAutoReply(denied, request), null);
      assert.equal(authorizeReplyAction({ ...configured, trigger_commands: ['/changed'] }, request), '10001');
    }
  }
});
