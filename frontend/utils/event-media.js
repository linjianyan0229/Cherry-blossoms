import { eventActor } from './display.js'

const SEGMENT_LABELS = {
  text: '文本', image: '图片', video: '视频', record: '语音', file: '文件',
  face: '表情', mface: '商城表情', forward: '合并转发', node: '转发消息',
  reply: '回复', share: '链接', contact: '联系人', location: '位置', music: '音乐',
  poke: '戳一戳', dice: '骰子', rps: '猜拳', xml: '卡片', json: '卡片',
  anonymous: '匿名消息', shake: '窗口抖动', gift: '礼物', tts: '文字转语音',
}
const MEDIA_TYPES = new Set(['image', 'video', 'record', 'file'])
const CARD_TYPES = new Set(['json', 'xml', 'share', 'music'])
const CQ_ENTITIES = { '&amp;': '&', '&#91;': '[', '&#93;': ']', '&#44;': ',' }

function text(value) {
  if (typeof value === 'string') return value.trim()
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function payloadOf(item) {
  const payload = item?.payload ?? item
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
}

function numericId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : ''
  return typeof value === 'string' && /^[1-9]\d{0,31}$/.test(value) ? value : ''
}

function isGroup(payload) {
  return payload.message_type === 'group' || Boolean(text(payload.group_id))
}

function userAvatar(id) {
  return id ? `https://q.qlogo.cn/headimg_dl?dst_uin=${id}&spec=100&img_type=jpg` : ''
}

export function eventAvatar(item) {
  const payload = payloadOf(item)
  const group = isGroup(payload)
  const senderId = numericId(payload.user_id) || numericId(payload.sender?.user_id)
  const groupId = numericId(payload.group_id)
  return {
    primary: group ? (groupId ? `https://p.qlogo.cn/gh/${groupId}/${groupId}/100` : '') : userAvatar(senderId),
    secondary: group ? userAvatar(senderId) : '',
    label: group ? text(payload.group_name) || (groupId ? `群 ${groupId}` : '群聊') : eventActor(item),
    isGroup: group,
  }
}

export function safeMediaUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\\]/.test(value)) return ''
  const input = value.trim()
  const authority = input.match(/^https?:\/\/([^/?#]*)/i)
  if (!authority?.[1] || authority[1].includes('@')) return ''
  try {
    const url = new URL(input)
    return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

function decodeCq(value) {
  // Decode once: &amp;#91; represents the literal text &#91;, not a new CQ token.
  return value.replace(/&(?:amp|#91|#93|#44);/g, entity => CQ_ENTITIES[entity])
}

function cqSegments(message) {
  const result = []
  const pattern = /\[CQ:([a-zA-Z0-9_-]+)((?:,[^\]]*)?)\]/g
  let cursor = 0
  for (const match of message.matchAll(pattern)) {
    if (match.index > cursor) result.push({ type: 'text', data: { text: decodeCq(message.slice(cursor, match.index)) } })
    const data = Object.fromEntries(match[2].slice(1).split(',').filter(Boolean).map(part => {
      const separator = part.indexOf('=')
      return separator < 0 ? [part, ''] : [part.slice(0, separator), decodeCq(part.slice(separator + 1))]
    }))
    result.push({ type: match[1], data })
    cursor = match.index + match[0].length
  }
  if (cursor < message.length) result.push({ type: 'text', data: { text: decodeCq(message.slice(cursor)) } })
  return result
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function decodeMarkup(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
  return value.replace(/&(?:#(x[0-9a-f]+|\d+)|(amp|quot|apos|lt|gt));/gi, (match, numeric, name) => {
    if (name) return named[name.toLowerCase()]
    const point = /^x/i.test(numeric) ? Number.parseInt(numeric.slice(1), 16) : Number(numeric)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : ''
  })
}

function cardText(value, maximum = 300) {
  if (typeof value !== 'string') return ''
  return decodeMarkup(value).replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maximum)
}

function firstText(values, maximum) {
  for (const value of values) {
    const result = cardText(value, maximum)
    if (result) return result
  }
  return ''
}

function firstUrl(values) {
  for (const value of values) {
    const result = safeMediaUrl(value)
    if (result) return result
  }
  return ''
}

function finishCard(fields = {}) {
  const title = cardText(fields.title)
  const description = cardText(fields.description, 1500)
  const image = safeMediaUrl(fields.image)
  const url = safeMediaUrl(fields.url)
  const source = cardText(fields.source, 100)
  const available = Boolean(title || description || image || url)
  return { title: title || (available ? '分享卡片' : '卡片暂不可用'), description, image, url, source, available }
}

function jsonCard(data) {
  let raw = data.data ?? data.json
  if (typeof raw === 'string') {
    if (raw.length > 262144) return finishCard()
    try { raw = JSON.parse(raw) } catch { return finishCard() }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return finishCard()
  const meta = plainObject(raw.meta)
  const candidates = [meta.detail_1, meta.news, meta.music, meta.miniapp, meta.detail, meta.video,
    ...Object.values(meta).slice(0, 20)]
  const details = candidates.map(value => plainObject(Array.isArray(value) ? value[0] : value)).filter(value => Object.keys(value).length)
  const fields = key => details.map(detail => detail[key])
  const appNames = {
    'com.tencent.miniapp_01': 'QQ 小程序', 'com.tencent.miniapp': 'QQ 小程序',
    'com.tencent.structmsg': '分享卡片', 'com.tencent.music': '音乐分享',
    'com.tencent.qqmusic': 'QQ 音乐', 'com.tencent.news': '腾讯新闻',
  }
  return finishCard({
    title: firstText([...fields('title'), ...fields('name'), raw.title, ...fields('desc'), raw.prompt]),
    description: firstText([...fields('desc'), ...fields('description'), ...fields('summary'), raw.description, raw.desc], 1500),
    image: firstUrl([...fields('preview'), ...fields('image'), ...fields('pic'), ...fields('cover'), raw.preview, raw.image]),
    url: firstUrl([...fields('qqdocurl'), ...fields('jumpUrl'), ...fields('jump_url'), ...fields('url'), ...fields('targetUrl'), raw.url, raw.jumpUrl]),
    source: firstText([...fields('tag'), ...fields('source'), ...fields('appName'), raw.source, typeof raw.app === 'string' && Object.hasOwn(appNames, raw.app) ? appNames[raw.app] : ''], 100),
  })
}

function xmlCard(data) {
  const raw = data.data ?? data.xml
  if (typeof raw !== 'string' || raw.length > 262144 || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(raw)) return finishCard()
  const attributes = tag => {
    const opening = raw.match(new RegExp(`<${tag}\\b([^>]*)>`, 'i'))?.[1] || ''
    const values = {}
    for (const match of opening.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = match[1].toLowerCase()
      if (['url', 'brief', 'name', 'cover', 'src', 'title', 'summary'].includes(key)) values[key] = decodeMarkup(match[2] ?? match[3])
    }
    return values
  }
  const contents = tag => raw.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'i'))?.[1]?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1') || ''
  const message = attributes('msg')
  const source = attributes('source')
  const picture = attributes('picture')
  const image = attributes('image')
  const item = attributes('item')
  return finishCard({
    title: firstText([contents('title'), item.title, message.brief]),
    description: firstText([contents('summary'), contents('des'), item.summary], 1500),
    image: firstUrl([picture.cover, picture.src, image.src, image.cover]),
    url: firstUrl([message.url, item.url, source.url, decodeMarkup(contents('url'))]),
    source: source.name,
  })
}

function parseCard(type, data) {
  if (type === 'json') return jsonCard(data)
  if (type === 'xml') return xmlCard(data)
  return finishCard({
    title: firstText([data.title, data.name]),
    description: firstText([data.content, data.description, data.desc], 1500),
    image: firstUrl([data.image, data.preview, data.cover]),
    url: firstUrl([data.url, data.jumpUrl]),
    source: firstText([data.source, type === 'music' ? '音乐分享' : '分享链接'], 100),
  })
}

function normalizeSegment(segment, index) {
  if (typeof segment === 'string') segment = { type: 'text', data: { text: segment } }
  if (!segment || typeof segment !== 'object' || Array.isArray(segment) || !text(segment.type)) return null
  const type = text(segment.type)
  const data = segment.data && typeof segment.data === 'object' && !Array.isArray(segment.data) ? segment.data : {}
  let label = Object.hasOwn(SEGMENT_LABELS, type) ? SEGMENT_LABELS[type] : `消息段：${type}`
  if (type === 'at') {
    const target = text(data.qq ?? data.user_id)
    label = target === 'all' ? '@全体成员' : target ? `@${target}` : '提及'
  } else if (type === 'file') {
    const name = text(data.name ?? data.file_name)
    if (name) label = `文件：${name}`
  } else if (type === 'share' && text(data.title)) label = `链接：${text(data.title)}`
  const media = MEDIA_TYPES.has(type)
  return {
    type,
    index,
    ...(type === 'text' ? { text: typeof data.text === 'string' ? data.text : text(data.text) } : {}),
    src: media ? safeMediaUrl(data.url) || safeMediaUrl(data.file) || safeMediaUrl(data.src) : '',
    poster: type === 'video' ? safeMediaUrl(data.thumb) || safeMediaUrl(data.thumbnail) || safeMediaUrl(data.poster) || safeMediaUrl(data.cover) : '',
    label,
    data,
    canResolve: ['image', 'video'].includes(type) && Boolean(text(data.file) || text(data.file_id)),
    ...(CARD_TYPES.has(type) ? { previewType: 'card', card: parseCard(type, data) } : {}),
  }
}

export function eventMessageSegments(item) {
  const payload = payloadOf(item)
  const message = payload.message_segments ?? payload.message ?? payload.raw_message
  const segments = typeof message === 'string' ? cqSegments(message) : Array.isArray(message) ? message : []
  // Preserve original array/token positions even when an invalid array element is skipped.
  return segments.map(normalizeSegment).filter(Boolean)
}

export function eventPreviewSegments(item) {
  return eventMessageSegments(item).filter(segment => ['image', 'video'].includes(segment.type) || CARD_TYPES.has(segment.type))
    .map(segment => CARD_TYPES.has(segment.type) ? { ...segment, type: 'card', originalType: segment.type, label: '卡片' } : segment)
}
