const DASH = '—';

function text(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return String(value);
  return '';
}

function labelOf(labels, value) {
  return Object.hasOwn(labels, value) ? labels[value] : '';
}

function payloadOf(item) {
  const value = item?.payload ?? item;
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function timestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return NaN;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) {
    const numeric = Number(value);
    // OneBot event times use seconds; received_at and browser clocks use milliseconds.
    return Math.abs(numeric) < 1e11 ? numeric * 1000 : numeric;
  }
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

export function formatTime(value, withDate = false) {
  const date = new Date(timestamp(value));
  if (!Number.isFinite(date.getTime())) return DASH;
  const options = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
  if (withDate) Object.assign(options, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return new Intl.DateTimeFormat('zh-CN', options).format(date);
}

export function relativeTime(value, now = Date.now()) {
  const at = timestamp(value);
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(at) || !Number.isFinite(current)) return DASH;
  const difference = current - at;
  const seconds = Math.floor(Math.abs(difference) / 1000);
  if (seconds < 60) return difference < -1000 ? '即将' : '刚刚';
  const units = [[31536000, '年'], [2592000, '个月'], [86400, '天'], [3600, '小时'], [60, '分钟']];
  const [size, unit] = units.find(([size]) => seconds >= size);
  return `${Math.floor(seconds / size)} ${unit}${difference < 0 ? '后' : '前'}`;
}

const SEGMENT_LABELS = {
  image: '图片', record: '语音', video: '视频', face: '表情', mface: '商城表情',
  file: '文件', forward: '合并转发', node: '转发消息', reply: '回复',
  share: '链接', contact: '联系人', location: '位置', music: '音乐',
  poke: '戳一戳', dice: '骰子', rps: '猜拳', xml: '卡片', json: '卡片',
  anonymous: '匿名消息', shake: '窗口抖动', gift: '礼物', tts: '文字转语音',
};

function decodeCq(value) {
  return value.replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&#44;/g, ',').replace(/&amp;/g, '&');
}

function segmentText(segment) {
  if (typeof segment === 'string') return cqText(segment);
  if (!segment || typeof segment !== 'object' || Array.isArray(segment)) return '';
  const type = text(segment.type);
  const data = segment.data && typeof segment.data === 'object' ? segment.data : {};
  if (type === 'text') return typeof data.text === 'string' ? data.text : text(data.text);
  if (type === 'at') {
    const target = text(data.qq ?? data.user_id);
    return target === 'all' ? '@全体成员' : target ? `@${target}` : '[提及]';
  }
  if (type === 'file') {
    const name = text(data.name ?? data.file);
    return name ? `[文件：${name}]` : '[文件]';
  }
  if (type === 'share') {
    const title = text(data.title);
    return title ? `[链接：${title}]` : '[链接]';
  }
  return `[${labelOf(SEGMENT_LABELS, type) || (type ? `消息段：${type}` : '消息')}]`;
}

function cqText(value) {
  const output = value.replace(/\[CQ:([^,\]]+)((?:,[^\]]*)?)\]/g, (_match, type, params) => {
    const data = Object.fromEntries(params.slice(1).split(',').filter(Boolean).map(part => {
      const index = part.indexOf('=');
      return index < 0 ? [part, ''] : [part.slice(0, index), decodeCq(part.slice(index + 1))];
    }));
    return segmentText({ type, data });
  });
  return decodeCq(output);
}

export function eventText(message) {
  if (typeof message === 'string') return cqText(message);
  if (Array.isArray(message)) return message.map(segmentText).join('');
  if (message && typeof message === 'object') {
    if (message.type) return segmentText(message);
    if (Array.isArray(message.message_segments)) return eventText(message.message_segments);
    if (message.message !== undefined) return eventText(message.message);
    if (typeof message.raw_message === 'string') return cqText(message.raw_message);
    if (typeof message.text === 'string') return message.text;
    return '[消息]';
  }
  return text(message);
}

const EVENT_KINDS = {
  group: { key: 'group', label: '群消息', tagType: 'primary', icon: 'ChatDotRound' },
  private: { key: 'private', label: '私聊消息', tagType: 'success', icon: 'UserFilled' },
  notice: { key: 'notice', label: '通知', tagType: 'warning', icon: 'Bell' },
  request: { key: 'request', label: '请求', tagType: 'danger', icon: 'QuestionFilled' },
  heartbeat: { key: 'heartbeat', label: '心跳', tagType: 'success', icon: 'Connection' },
  system: { key: 'system', label: '系统', tagType: 'info', icon: 'Connection' },
  unknown: { key: 'unknown', label: '未知事件', tagType: 'info', icon: 'MoreFilled' },
};

export function eventKind(item) {
  const payload = payloadOf(item);
  let key = 'unknown';
  if (payload.post_type === 'message' || payload.post_type === 'message_sent') {
    if (payload.message_type === 'group' || payload.message_type === 'private') key = payload.message_type;
  } else if (payload.post_type === 'notice' || payload.post_type === 'request') {
    key = payload.post_type;
  } else if (payload.post_type === 'meta_event') {
    key = payload.meta_event_type === 'heartbeat' ? 'heartbeat' : 'system';
  }
  return { ...EVENT_KINDS[key] };
}

export function sourceLabel(source) {
  return labelOf({ preview: '模拟', 'http-post': 'HTTP', 'reverse-ws': 'WebSocket' }, text(source)) || text(source) || '未知来源';
}

export function eventActor(item) {
  const payload = payloadOf(item);
  const sender = payload.sender && typeof payload.sender === 'object' ? payload.sender : {};
  return text(sender.card) || text(sender.nickname) || text(payload.nickname)
    || text(payload.user_id) || text(sender.user_id) || (text(payload.self_id) ? `机器人 ${text(payload.self_id)}` : '未知来源');
}

export function eventContext(item) {
  const payload = payloadOf(item);
  const groupId = text(payload.group_id);
  const userId = text(payload.user_id ?? payload.sender?.user_id);
  const selfId = text(payload.self_id);
  if (groupId) return `群 ${groupId}`;
  if (userId) return `用户 ${userId}`;
  if (selfId) return `机器人 ${selfId}`;
  return '系统事件';
}

const NOTICE_LABELS = {
  group_upload: '群文件上传', group_admin: '群管理员变更', group_decrease: '群成员减少',
  group_increase: '群成员增加', group_ban: '群禁言', friend_add: '新增好友',
  group_recall: '群消息撤回', friend_recall: '私聊消息撤回', notify: '系统通知',
  group_card: '群名片变更', offline_file: '离线文件', client_status: '客户端状态变更', essence: '精华消息变更',
};

const SUBTYPE_LABELS = {
  add: '添加', invite: '邀请', approve: '批准入群', leave: '主动退群', kick: '移出群聊',
  kick_me: '机器人被移出群聊', set: '设置', unset: '取消', ban: '禁言', lift_ban: '解除禁言',
  poke: '戳一戳', lucky_king: '红包运气王', honor: '群荣誉变更', connect: '已连接', enable: '已启用', disable: '已停用',
};

export function eventSummary(item) {
  const payload = payloadOf(item);
  const kind = eventKind(item).key;
  if (kind === 'group' || kind === 'private') {
    const message = payload.message_segments ?? payload.message ?? payload.raw_message;
    return eventText(message).trim() || '空消息';
  }
  if (kind === 'heartbeat') {
    const status = payload.status && typeof payload.status === 'object' ? payload.status : {};
    const parts = ['心跳'];
    if (status.online === true) parts.push('在线');
    else if (status.online === false) parts.push('离线');
    if (status.good === true) parts.push('运行正常');
    else if (status.good === false) parts.push('运行异常');
    const interval = Number(payload.interval);
    if (Number.isFinite(interval) && interval > 0) parts.push(`间隔 ${interval / 1000} 秒`);
    return parts.join(' · ');
  }
  if (kind === 'notice') {
    const notice = text(payload.notice_type);
    const subtype = text(payload.sub_type);
    const parts = [labelOf(NOTICE_LABELS, notice) || (notice ? `通知：${notice}` : '通知')];
    if (subtype) parts.push(labelOf(SUBTYPE_LABELS, subtype) || subtype);
    const fileName = text(payload.file?.name);
    if (fileName) parts.push(fileName);
    return parts.join(' · ');
  }
  if (kind === 'request') {
    const request = text(payload.request_type);
    const parts = [request === 'friend' ? '好友申请' : request === 'group' ? '入群申请' : '请求'];
    const subtype = text(payload.sub_type);
    if (subtype) parts.push(labelOf(SUBTYPE_LABELS, subtype) || subtype);
    const comment = text(payload.comment);
    if (comment) parts.push(comment);
    return parts.join(' · ');
  }
  if (kind === 'system') {
    const meta = text(payload.meta_event_type);
    const subtype = text(payload.sub_type);
    const label = meta === 'lifecycle' ? '生命周期' : meta === 'status_update' ? '状态更新' : meta ? `系统事件：${meta}` : '系统事件';
    return subtype ? `${label} · ${labelOf(SUBTYPE_LABELS, subtype) || subtype}` : label;
  }
  const message = payload.message_segments ?? payload.message ?? payload.raw_message;
  if (message !== undefined) return eventText(message).trim() || '空消息';
  const postType = text(payload.post_type);
  return postType ? `未知事件：${postType}` : '未知事件';
}

export function logLevelLabel(level) {
  return labelOf({ info: '信息', success: '成功', warn: '警告', warning: '警告', error: '错误', debug: '调试' }, text(level)) || text(level) || '信息';
}

export function logCategoryLabel(category) {
  return labelOf({ event: '事件', api: '接口', connection: '连接', protocol: '协议', auth: '认证', system: '系统' }, text(category)) || text(category) || '系统';
}

const ERROR_LABELS = {
  'No OneBot reverse WebSocket is connected.': '尚未连接 OneBot 反向 WebSocket。',
  'OneBot action timed out.': 'OneBot 操作超时，请稍后重试。',
  'Could not write to OneBot connection.': '无法向 OneBot 连接发送操作。',
  'OneBot connection closed.': 'OneBot 连接已断开。',
  'WebSocket connection error.': 'WebSocket 连接异常。',
  'Action limit reached. Try again in a minute.': '操作过于频繁，请一分钟后再试。',
  'This action is not enabled in the web console.': '控制台尚未开放此操作。',
  'Request body is too large.': '请求内容过大。',
  'Invalid request body.': '请求内容格式错误。',
  'Invalid action request.': '操作请求格式错误。',
  'Failed to fetch': '请求失败，请检查网络连接。',
};

export function errorMessage(error, fallback = '操作失败，请稍后重试。') {
  const message = typeof error === 'string' ? error : text(error?.error) || text(error?.message) || text(error?.wording);
  return labelOf(ERROR_LABELS, message) || message || text(fallback) || '操作失败，请稍后重试。';
}
