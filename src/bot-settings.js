const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SETTINGS_KEYS = ['trigger_commands', 'user_whitelist', 'group_whitelist'];
const SETTINGS_STORAGE_KEYS = [...SETTINGS_KEYS, 'auto_reply_enabled'];
const MAX_INPUT_ENTRIES = 1000;
const MAX_SETTINGS_BYTES = 64 * 1024;
const POSITIVE_ID = /^[1-9]\d{0,19}$/;
const EVENT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const CQ_PATTERN = /\[CQ:[a-zA-Z0-9_-]+(?:,[^\]]*)?\]/;
const CQ_ENTITIES = { '&amp;': '&', '&#91;': '[', '&#93;': ']', '&#44;': ',' };
const AUTO_REPLY_SEGMENT_LABELS = {
  reply: '引用消息，未读取被引用的内容', image: '图片，未读取内容',
  record: '语音，未转写内容', video: '视频，未读取内容', file: '文件，未读取内容',
  forward: '合并转发，未读取内容', node: '转发消息，未读取内容',
  face: '表情', mface: '商城表情', at: '提及用户',
  share: '链接分享，未读取内容', contact: '联系人分享', location: '位置分享',
  music: '音乐分享，未读取内容', xml: '卡片，未读取内容', json: '卡片，未读取内容',
  poke: '戳一戳', dice: '骰子', rps: '猜拳', anonymous: '匿名消息',
  shake: '窗口抖动', gift: '礼物', tts: '文字转语音，未读取内容',
};
const MAX_AUTO_REPLY_SEGMENTS = 128;

function settingsError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function emptySettings() {
  return { trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false };
}

function normalizeSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![SETTINGS_KEYS.length, SETTINGS_STORAGE_KEYS.length].includes(Object.keys(value).length)
    || SETTINGS_KEYS.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !SETTINGS_STORAGE_KEYS.includes(key))
    || (Object.hasOwn(value, 'auto_reply_enabled') && typeof value.auto_reply_enabled !== 'boolean')) {
    throw settingsError(400, '请提交触发命令、用户白名单和群白名单三个完整数组。');
  }
  const result = emptySettings();
  result.auto_reply_enabled = value.auto_reply_enabled ?? false;
  for (const key of SETTINGS_KEYS) {
    const list = value[key];
    if (!Array.isArray(list) || list.length > MAX_INPUT_ENTRIES) {
      throw settingsError(400, '每项设置必须是数组，原始条目不能超过 1000 条。');
    }
    const seen = new Set();
    for (const item of list) {
      if (typeof item !== 'string') throw settingsError(400, '命令和白名单条目必须是字符串。');
      const text = item.trim();
      if (!text) continue;
      if (key === 'trigger_commands') {
        if (Array.from(text).length > 32 || /[\s\u0000-\u001f\u007f]/u.test(text) || /\[CQ:/i.test(text)) {
          throw settingsError(400, '触发命令最多 32 个字符，不能包含空白、控制字符或 CQ 码。');
        }
      } else if (!POSITIVE_ID.test(text)) {
        throw settingsError(400, '白名单 ID 必须是最多 20 位、不含前导零的正整数字符串。');
      }
      if (!seen.has(text)) {
        seen.add(text);
        result[key].push(text);
      }
    }
    const maximum = key === 'trigger_commands' ? 32 : 500;
    if (result[key].length > maximum) throw settingsError(400, key === 'trigger_commands'
      ? '触发命令去重后最多 32 条。' : '每个白名单去重后最多 500 条。');
  }
  return result;
}

function createBotSettingsStore({ filePath }) {
  let current = emptySettings();
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SETTINGS_BYTES) throw new Error('Invalid settings file.');
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!saved || ![1, 2].includes(saved.version) || Object.keys(saved).length !== 2 || !Object.hasOwn(saved, 'settings')
      || (saved.version === 1 && Object.hasOwn(saved.settings, 'auto_reply_enabled'))
      || (saved.version === 2 && !Object.hasOwn(saved.settings, 'auto_reply_enabled'))) throw new Error('Invalid settings version.');
    current = normalizeSettings(saved.settings);
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    // A missing file means the first launch. Every other read/validation error
    // stops startup rather than silently disabling configured restrictions.
    if (error.code !== 'ENOENT') throw new Error('机器人设置文件无法安全读取，请检查文件权限和内容后再启动。');
  }

  function get() {
    return { ...Object.fromEntries(SETTINGS_KEYS.map(key => [key, [...current[key]]])),
      auto_reply_enabled: current.auto_reply_enabled };
  }

  function put(value) {
    const candidate = normalizeSettings(value);
    const directory = path.dirname(filePath);
    const temporary = path.join(directory, `.bot-settings-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`);
    let descriptor;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.fchmodSync(descriptor, 0o600);
      fs.writeFileSync(descriptor, JSON.stringify({ version: 2, settings: candidate }), 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      // Rename is the final fallible commit operation. Do not mutate memory
      // until the complete 0600 file has atomically replaced the old version.
      fs.renameSync(temporary, filePath);
    } catch {
      throw settingsError(503, '暂时无法保存机器人设置，请检查持久化存储后重试。');
    } finally {
      if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} }
      try { fs.unlinkSync(temporary); } catch { /* A successful rename leaves no temporary file. */ }
    }
    current = candidate;
    return get();
  }

  return { get, put };
}

function oneBotId(value) {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return '';
  return (typeof value === 'string' || typeof value === 'number') && POSITIVE_ID.test(String(value)) ? String(value) : '';
}

function leadingMessageText(payload) {
  // Only the canonical OneBot message can authorize a reply. Presentation-only
  // fields must never override the actual message content.
  const message = payload?.message ?? payload?.raw_message;
  if (typeof message === 'string') {
    const firstCq = message.match(CQ_PATTERN);
    const prefix = firstCq ? message.slice(0, firstCq.index) : message;
    const text = prefix.replace(/&(?:amp|#91|#93|#44);/g, entity => CQ_ENTITIES[entity]);
    // A non-text segment is not an end-of-message command delimiter.
    return text.trimStart() + (firstCq ? '\ufffc' : '');
  }
  if (!Array.isArray(message)) return '';
  let text = '';
  for (const segment of message) {
    if (!segment || Array.isArray(segment) || segment.type !== 'text'
      || !segment.data || typeof segment.data !== 'object' || Array.isArray(segment.data)
      || typeof segment.data.text !== 'string') return text.trimStart() + '\ufffc';
    text += segment.data.text;
  }
  return text.trimStart();
}

function rulesConfigured(settings) {
  return SETTINGS_KEYS.some(key => settings[key].length > 0);
}

function extractPrivateMessageText(payload) {
  const message = payload?.message ?? payload?.raw_message;
  let segments = message;
  if (typeof message === 'string') {
    segments = [];
    const pattern = /\[CQ:([a-zA-Z0-9_-]+)(?:,[^\]]*)?\]/g;
    let cursor = 0;
    const appendText = value => {
      // Parse CQ tokens before decoding entities so escaped user text cannot
      // become a media segment. Never forward CQ attributes or media URLs.
      if (/\[CQ:/i.test(value)) return false;
      if (value) segments.push({ type: 'text', data: {
        text: value.replace(/&(?:amp|#91|#93|#44);/g, entity => CQ_ENTITIES[entity]),
      } });
      return true;
    };
    for (const match of message.matchAll(pattern)) {
      if (!appendText(message.slice(cursor, match.index))) return '';
      segments.push({ type: match[1], data: {} });
      if (segments.length > MAX_AUTO_REPLY_SEGMENTS) return '';
      cursor = match.index + match[0].length;
    }
    if (!appendText(message.slice(cursor))) return '';
  }
  if (!Array.isArray(segments) || segments.length > MAX_AUTO_REPLY_SEGMENTS) return '';
  let text = '';
  for (const segment of segments) {
    if (!segment || Array.isArray(segment) || typeof segment.type !== 'string'
      || !/^[a-zA-Z0-9_-]{1,64}$/.test(segment.type)
      || !segment.data || typeof segment.data !== 'object' || Array.isArray(segment.data)) return '';
    if (segment.type === 'text') {
      if (typeof segment.data.text !== 'string') return '';
      text += segment.data.text;
    } else {
      const label = Object.hasOwn(AUTO_REPLY_SEGMENT_LABELS, segment.type)
        ? AUTO_REPLY_SEGMENT_LABELS[segment.type] : '其他消息，未读取内容';
      text += `[${label}]`;
    }
    if (text.length > 4000) return '';
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) return '';
  return text.trim();
}

function eligiblePrivateAutoReply(settings, { event, sourceSelfId, currentSelfId }) {
  if (!settings.auto_reply_enabled || !event || !['reverse-ws', 'http-post'].includes(event.source)) return null;
  const payload = event.payload;
  const account = oneBotId(currentSelfId);
  const sourceAccount = oneBotId(sourceSelfId);
  const sender = oneBotId(payload?.user_id);
  if (payload?.post_type !== 'message' || payload.message_type !== 'private'
    || !account || sourceAccount !== account || oneBotId(payload.self_id) !== sourceAccount
    || !sender || sender === account
    || (payload.sender?.user_id != null && oneBotId(payload.sender.user_id) !== sender)) return null;
  const message = extractPrivateMessageText(payload);
  if (!message) return null;
  try {
    authorizeReplyAction(settings, {
      action: 'send_private_msg', params: { user_id: sender, message: 'reply' },
      eventId: event.id, event, sourceSelfId: sourceAccount, currentSelfId: account,
    });
  } catch { return null; }
  return { sourceSelfId: sourceAccount, userId: sender, message };
}

function authorizeReplyAction(settings, { action, params, eventId, event, sourceSelfId, currentSelfId }) {
  if (!['send_private_msg', 'send_group_msg'].includes(action) || !rulesConfigured(settings)) return null;
  if (typeof eventId !== 'string' || !EVENT_ID.test(eventId)) throw settingsError(400, '启用回复规则后，发送消息必须提供有效的 event_id。');
  const payload = event?.payload;
  const account = oneBotId(currentSelfId);
  const sourceAccount = oneBotId(sourceSelfId);
  const payloadAccount = oneBotId(payload?.self_id);
  const sender = oneBotId(payload?.user_id);
  const privateMessage = action === 'send_private_msg';
  if (!event || event.id !== eventId || !['reverse-ws', 'http-post'].includes(event.source)
    || payload?.post_type !== 'message' || payload.message_type !== (privateMessage ? 'private' : 'group')
    || !account || sourceAccount !== account || payloadAccount !== sourceAccount || !sender || sender === account
    || (payload.sender?.user_id != null && oneBotId(payload.sender.user_id) !== sender)) {
    throw settingsError(403, '只能回复当前机器人真实收到且账号一致的私聊或群聊消息。');
  }
  const target = privateMessage ? sender : oneBotId(payload.group_id);
  const targetKey = privateMessage ? 'user_id' : 'group_id';
  if (!target || oneBotId(params?.[targetKey]) !== target) throw settingsError(403, '发送目标必须与引用消息的会话一致。');
  if (settings.user_whitelist.length || settings.group_whitelist.length) {
    const list = privateMessage ? settings.user_whitelist : settings.group_whitelist;
    if (!list.includes(target)) throw settingsError(403, privateMessage ? '该用户未在用户白名单中。' : '该群未在群白名单中。');
  }
  // Wake words scope to group conversations. Private replies still pass the
  // same event provenance, account, target and whitelist checks above.
  if (!privateMessage && settings.trigger_commands.length) {
    const text = leadingMessageText(payload);
    const matches = settings.trigger_commands.some(command => text.startsWith(command)
      && (text.length === command.length || /\s/u.test(text[command.length])));
    if (!matches) throw settingsError(403, '引用消息的开头未匹配当前触发命令。');
  }
  return sourceAccount;
}

module.exports = { authorizeReplyAction, createBotSettingsStore, eligiblePrivateAutoReply, extractPrivateMessageText,
  leadingMessageText, normalizeSettings, oneBotId, rulesConfigured };
