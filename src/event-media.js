const CQ_ENTITIES = { '&amp;': '&', '&#91;': '[', '&#93;': ']', '&#44;': ',' };

function mediaError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function safeMediaUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\\]/.test(value)) return '';
  const input = value.trim();
  const authority = input.match(/^https?:\/\/([^/?#]*)/i);
  if (!authority?.[1] || authority[1].includes('@')) return '';
  try {
    const url = new URL(input);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function decodeCq(value) {
  return value.replace(/&(?:amp|#91|#93|#44);/g, entity => CQ_ENTITIES[entity]);
}

function cqSegments(message) {
  const result = [];
  const pattern = /\[CQ:([a-zA-Z0-9_-]+)((?:,[^\]]*)?)\]/g;
  let cursor = 0;
  for (const match of message.matchAll(pattern)) {
    if (match.index > cursor) result.push({ type: 'text', data: { text: decodeCq(message.slice(cursor, match.index)) } });
    const data = Object.fromEntries(match[2].slice(1).split(',').filter(Boolean).map(part => {
      const separator = part.indexOf('=');
      return separator < 0 ? [part, ''] : [part.slice(0, separator), decodeCq(part.slice(separator + 1))];
    }));
    result.push({ type: match[1], data });
    cursor = match.index + match[0].length;
  }
  if (cursor < message.length) result.push({ type: 'text', data: { text: decodeCq(message.slice(cursor)) } });
  return result;
}

function eventMediaSegment(event, segmentIndex) {
  if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 0) throw mediaError(400, '媒体索引无效。');
  const payload = event?.payload;
  const message = payload?.message_segments ?? payload?.message ?? payload?.raw_message;
  const segments = typeof message === 'string' ? cqSegments(message) : Array.isArray(message) ? message : [];
  const segment = segments[segmentIndex];
  const type = typeof segment?.type === 'string' ? segment.type.trim() : '';
  if (!segment || Array.isArray(segment) || !['image', 'video'].includes(type)) {
    throw mediaError(400, '所选消息段不是图片或视频。');
  }
  const data = segment.data && typeof segment.data === 'object' && !Array.isArray(segment.data) ? segment.data : {};
  return { type, data };
}

function mediaFileId(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return '';
  const input = String(value).trim();
  // Only replay an opaque identifier from the selected event, never a URL or local path.
  if (!input || input.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(input)
    || /^[a-z][a-z0-9+.-]*:/i.test(input) || /^[/.~]/.test(input)
    || /(?:^|\/)\.\.(?:\/|$)/.test(input)) return '';
  return input;
}

function fileName(value) {
  if (typeof value !== 'string') return '';
  const name = value.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return name && name !== '.' && name !== '..' ? name.slice(0, 255) : '';
}

function firstUrl(data, keys) {
  for (const key of keys) {
    const url = safeMediaUrl(data?.[key]);
    if (url) return url;
  }
  return '';
}

function createMediaRateLimiter({ limit = 60, windowMs = 60_000, now = Date.now } = {}) {
  const requests = new Map();
  return ip => {
    const current = now();
    for (const [key, timestamps] of requests) {
      if (timestamps[timestamps.length - 1] <= current - windowMs) requests.delete(key);
    }
    const recent = (requests.get(ip) || []).filter(timestamp => current - timestamp < windowMs);
    if (recent.length >= limit) return false;
    recent.push(current);
    requests.set(ip, recent);
    return true;
  };
}

async function resolveEventMedia(event, segmentIndex, executeAction) {
  const { type, data } = eventMediaSegment(event, segmentIndex);
  const identifier = mediaFileId(data.file_id) || mediaFileId(data.file);
  let resolved = null;
  if (identifier) {
    try {
      // NapCat resolves video IDs with get_file; it does not expose get_video.
      const result = await executeAction(type === 'image' ? 'get_image' : 'get_file', { file: identifier });
      if (result?.status !== 'ok' || result.retcode !== 0 || !result.data || typeof result.data !== 'object') {
        throw mediaError(502, '网关暂时无法获取该媒体。');
      }
      resolved = result.data;
    } catch (error) {
      if (error?.statusCode === 503) throw mediaError(503, '该事件所属账号的 API 连接已断开。');
      if (error?.statusCode === 504) throw mediaError(504, '获取媒体超时，请稍后重试。');
      // Upstream messages may contain container paths, signed URLs or other private data.
      throw mediaError(502, '网关暂时无法获取该媒体。');
    }
  }
  // A get_file local path/base64 result is not accessible to the browser or this container.
  // When explicitly refreshing an ID, never disguise a failed resolution with its stale event URL.
  const url = firstUrl(resolved || data, ['url', 'file', 'src']);
  if (!url) throw mediaError(502, '该媒体暂未提供可访问的 HTTP(S) 地址。');
  const poster = type === 'video'
    ? firstUrl(resolved, ['thumb', 'thumbnail', 'poster', 'cover']) || firstUrl(data, ['thumb', 'thumbnail', 'poster', 'cover']) : '';
  const name = fileName(resolved?.file_name) || fileName(data.file_name) || fileName(data.name);
  return { type, url, ...(poster ? { poster } : {}), ...(name ? { file_name: name } : {}) };
}

module.exports = { createMediaRateLimiter, eventMediaSegment, resolveEventMedia, safeMediaUrl };
